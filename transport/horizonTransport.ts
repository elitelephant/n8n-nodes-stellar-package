import { sleep } from 'n8n-workflow';

import {
	extractBaseAddress,
	Keypair,
	MuxedAccount,
	StrKey,
	TransactionBuilder,
} from '../bundled/stellarBase';
import { networkFailureText } from './redact';
import {
	HorizonTransportError,
	MemoRequiredError,
	UNCERTAIN_SUBMIT_KINDS,
	type HorizonJson,
	type HttpRequestFn,
	type LookupByHashResult,
	type SubmitOutcome,
	type SubmitOutcomeKind,
} from './types';

/** Horizon stores account data values as base64; SEP-29 value "1" is "MQ==". */
const MEMO_REQUIRED_DATA_VALUE = 'MQ==';
const MEMO_REQUIRED_DATA_KEY = 'config.memo_required';

const PAYMENT_LIKE_OPS = new Set([
	'payment',
	'path_payment_strict_send',
	'path_payment_strict_receive',
	'account_merge',
]);

export interface HorizonTransportOptions {
	httpRequest: HttpRequestFn;
	horizonUrl: string;
	/** Default delay between hash lookups after an uncertain submit (ms). */
	lookupDelayMs?: number;
	/** Max lookup attempts after an uncertain submit. */
	lookupAttempts?: number;
}

const CHECK_PAID_MEMO_TYPES = new Set(['text', 'id', 'hash', 'return']);
const DEFAULT_POLL_MAX_PAGES = 20;
/** Get Payments for an M-address: Horizon page size and page cap of its walk. */
export const MUXED_PAYMENTS_PAGE_SIZE = 200;
export const MUXED_PAYMENTS_MAX_PAGES = DEFAULT_POLL_MAX_PAGES;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Bootstrap catch-up window for the first poll with no cursor (N6).
 *
 * Pattern (n8n Outlook Trigger + Horizon paging): do not replay ancient history; emit
 * only inbound ops whose `created_at` falls inside this window, then park the cursor at
 * the newest raw tip. Covers the common publish→first-poll gap when the first scheduled
 * poll runs soon after activate. Prefer a poll interval ≤ this window.
 *
 * This is **not** XDR/transaction TTL and **not** the F21 page-cap
 * (`incompleteBootstrap`). Do not widen this constant to compensate for page-cap loss.
 *
 * Note: if the first successful poll is delayed beyond this window, older gap
 * payments are skipped. n8n may also discard an activate-time staticData write before
 * the first poll (platform) — the catch-up runs on that first committed poll instead.
 */
export const BOOTSTRAP_CATCHUP_MS = 5 * 60 * 1000;

/**
 * @deprecated Alias of {@link BOOTSTRAP_CATCHUP_MS} (formerly a 26h tip lookback).
 */
export const BOOTSTRAP_RECENT_MS = BOOTSTRAP_CATCHUP_MS;

/** Result of {@link HorizonTransport.submitAndResolve}. */
export type SubmitAndResolveResult = {
	submit: SubmitOutcome;
	lookup?: LookupByHashResult;
	derivedHash: string;
	envelopeHash: string;
	settled?: boolean;
	/** True when this hash was already successful on ledger — not a new payment. */
	alreadyOnLedger?: boolean;
	/**
	 * True when the identity-checked lookup found this transaction on the ledger as
	 * failed (`successful: false`): definitive, the payment did not happen, the fee
	 * was charged and the sequence number was used.
	 */
	failedOnLedger?: boolean;
	/**
	 * Only with `lookupAfterReject`: after a definitive reject, the lookup did not
	 * find this transaction (404, a failed lookup, or another transaction's record).
	 */
	notOnLedger?: boolean;
};

export type PollPaymentsOptions = {
	inboundOnly?: boolean;
	/** Fetch Test Event: return one recent inbound; caller must not persist nextCursor. */
	sampleOnly?: boolean;
	maxPages?: number;
	pageSize?: number;
	/** Override {@link BOOTSTRAP_CATCHUP_MS} (tests). */
	bootstrapCatchupMs?: number;
	/** @deprecated Use {@link PollPaymentsOptions.bootstrapCatchupMs}. */
	bootstrapRecentMs?: number;
};

/**
 * Stable amount/from/to aliases for trigger consumers; keeps Horizon fields.
 * Memo comes from `join=transactions` when Horizon includes it on the payment row.
 * `account_merge`: Horizon never carries an amount — set `amount: null` explicitly so
 * consumers see a consistent shape (`from`/`to` from `account`/`into`).
 *
 * Without a watched account, an `invoke_host_function` row takes the fields of its first
 * `transfer`/`mint` balance change, which may name another account. Use
 * {@link enrichPaymentRecords} with the watched account to report only its own changes.
 */
export function enrichPaymentRecord(op: HorizonJson): HorizonJson {
	const out: HorizonJson = { ...op };
	const type = String(op.type ?? '');
	if (type === 'create_account') {
		if (out.amount == null && op.starting_balance != null) out.amount = op.starting_balance;
		if (out.to == null && op.account != null) out.to = op.account;
		if (out.from == null && op.funder != null) out.from = op.funder;
	} else if (type === 'account_merge') {
		// Horizon merge rows have account/into only — normalize aliases + explicit null amount.
		out.to = out.to ?? op.into ?? null;
		out.from = out.from ?? op.account ?? null;
		if (!('amount' in out) || out.amount === undefined) out.amount = null;
		if (out.asset_type == null) out.asset_type = 'native';
	} else if (type === 'invoke_host_function') {
		const changes = op.asset_balance_changes;
		if (Array.isArray(changes)) {
			for (const raw of changes) {
				const ch = asRecord(raw);
				const chType = String(ch.type ?? '');
				if (chType !== 'transfer' && chType !== 'mint') continue;
				if (out.amount == null && ch.amount != null) out.amount = ch.amount;
				if (out.to == null && ch.to != null) out.to = ch.to;
				if (out.from == null && ch.from != null) out.from = ch.from;
				if (out.asset_type == null && ch.asset_type != null) out.asset_type = ch.asset_type;
				if (out.asset_code == null && ch.asset_code != null) out.asset_code = ch.asset_code;
				if (out.asset_issuer == null && ch.asset_issuer != null) {
					out.asset_issuer = ch.asset_issuer;
				}
				break;
			}
		}
	}
	return out;
}

/**
 * Items for one Horizon payments row, as the watched account sees it.
 *
 * Classic rows give one record, as {@link enrichPaymentRecord}. An `invoke_host_function`
 * row gives one record per balance change that went to the watched account (see
 * {@link ownInboundChanges}, `net` view): amount, asset, from and to come only from that
 * change, after same-operation clawbacks and burns from the watched account. Each record
 * carries `asset_balance_change_index` (the change's position in `asset_balance_changes`,
 * which stays Horizon's full list for the operation) and, when the change names a muxed
 * id, `to_muxed_id` (plus `to_muxed` for an M-address watcher). A row whose own changes
 * are all clawed back or burned gives no record.
 *
 * Without `ref` it returns `[enrichPaymentRecord(op)]`.
 */
export function enrichPaymentRecords(op: HorizonJson, ref?: AccountRef): HorizonJson[] {
	if (!ref || String(op.type ?? '') !== 'invoke_host_function') {
		return [enrichPaymentRecord(op)];
	}
	return ownInboundChanges(op, ref).net.map((own) => {
		const ch = own.change;
		const out: HorizonJson = { ...op };
		for (const key of ['amount', 'from', 'to', 'asset_type', 'asset_code', 'asset_issuer']) {
			delete out[key];
		}
		out.amount = own.amount;
		out.to = ch.to;
		if (ch.from != null) out.from = ch.from;
		if (ch.asset_type != null) out.asset_type = ch.asset_type;
		if (ch.asset_code != null) out.asset_code = ch.asset_code;
		if (ch.asset_issuer != null) out.asset_issuer = ch.asset_issuer;
		out.asset_balance_change_index = own.index;
		const muxedId = changeMuxedId(ch);
		if (muxedId) {
			out.to_muxed_id = muxedId;
			if (ref.muxedAddress) out.to_muxed = ref.muxedAddress;
		}
		return out;
	});
}

/** Local Horizon hosts (e.g. Raven / quickstart) keep cleartext http — do not force https. */
const LOCAL_HORIZON_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/**
 * Normalize Horizon URLs: strip a trailing slash; upgrade cleartext http → https for
 * public hosts so POSTs are not turned into GETs by a 301. Keep http for localhost /
 * 127.0.0.1 / ::1 (local Raven Horizon such as http://localhost:8000).
 * Refuses non-http(s) schemes.
 */
export function normalizeHorizonUrl(horizonUrl: string): string {
	const raw = horizonUrl.trim();
	if (!raw) {
		throw new HorizonTransportError('Horizon URL is required', { kind: 'invalid_horizon_url' });
	}
	let parsed: URL | undefined;
	let parseFailed = false;
	try {
		parsed = new URL(raw);
	} catch {
		parseFailed = true;
	}
	if (parseFailed || !parsed) {
		throw new HorizonTransportError('Horizon URL is not a valid URL', {
			kind: 'invalid_horizon_url',
		});
	}
	if (parsed.protocol === 'http:') {
		// URL.hostname is bare for IPv4/names; IPv6 may appear as ::1 or [::1].
		const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
		if (!LOCAL_HORIZON_HOSTS.has(host)) {
			parsed.protocol = 'https:';
		}
		return parsed.toString().replace(/\/+$/, '');
	}
	if (parsed.protocol !== 'https:') {
		throw new HorizonTransportError('Horizon URL must be http(s)', {
			kind: 'invalid_horizon_url',
		});
	}
	return raw.replace(/\/+$/, '');
}

/**
 * True when Check Paid has at least one exclusive since bound (H-REUSE across runs).
 * Used when Match Any Memo is on — empty memo + no bound would sticky-reuse the first hit.
 */
export function hasCheckPaidSinceBound(params: {
	receivedAfter?: string;
	sinceTransactionHash?: string;
	sinceCursor?: string;
}): boolean {
	if (params.receivedAfter != null && String(params.receivedAfter).trim() !== '') return true;
	if (params.sinceTransactionHash != null && String(params.sinceTransactionHash).trim() !== '') {
		return true;
	}
	if (params.sinceCursor != null && String(params.sinceCursor).trim() !== '') return true;
	return false;
}

/**
 * Hash / return memos: accept 64-hex (compared via base64) or exact Horizon base64 (32 bytes).
 * Other formats throw with a format message (never silent paid:false).
 */
export function normalizeHashReturnMemoInput(input: string): { kind: 'hex' | 'base64'; value: string } {
	const want = input.trim();
	if (!want) {
		throw new HorizonTransportError('Memo is empty', { kind: 'invalid_memo' });
	}
	let hex = want.toLowerCase();
	if (hex.startsWith('0x')) hex = hex.slice(2);
	if (/^[0-9a-f]{64}$/.test(hex)) {
		return { kind: 'hex', value: hex };
	}
	let decoded: Buffer | undefined;
	try {
		decoded = Buffer.from(want, 'base64');
	} catch {
		decoded = undefined;
	}
	// Exact base64 of 32 bytes; reject ambiguous / padded-wrong forms that do not round-trip.
	if (
		decoded &&
		decoded.length === 32 &&
		decoded.toString('base64') === want
	) {
		return { kind: 'base64', value: want };
	}
	throw new HorizonTransportError(
		'Hash/Return Memo must be 64 hex characters or the exact 32-byte base64 Horizon value',
		{ kind: 'invalid_memo' },
	);
}

/** Compare user hash/return memo input to Horizon's base64 memo field. */
export function hashReturnMemoMatches(userMemo: string, horizonMemo: string): boolean {
	const normalized = normalizeHashReturnMemoInput(userMemo);
	const got = String(horizonMemo ?? '');
	if (normalized.kind === 'base64') {
		return normalized.value === got;
	}
	const asB64 = Buffer.from(normalized.value, 'hex').toString('base64');
	return asB64 === got;
}

/** Require a Horizon collection body (`_embedded.records` array). Empty list is ok. */
export function requireHorizonRecords(
	body: unknown,
	what: string,
): HorizonJson[] {
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		throw new HorizonTransportError(
			`This address did not answer like Horizon (${what}: expected a JSON object with _embedded.records)`,
			{ kind: 'invalid_horizon_response', body },
		);
	}
	const record = body as HorizonJson;
	const embedded = record._embedded;
	if (!embedded || typeof embedded !== 'object' || Array.isArray(embedded)) {
		throw new HorizonTransportError(
			`This address did not answer like Horizon (${what}: missing _embedded.records)`,
			{ kind: 'invalid_horizon_response', body },
		);
	}
	const records = (embedded as HorizonJson).records;
	if (!Array.isArray(records)) {
		throw new HorizonTransportError(
			`This address did not answer like Horizon (${what}: _embedded.records is not a list)`,
			{ kind: 'invalid_horizon_response', body },
		);
	}
	return records.map((r) => asRecord(r));
}

export interface MemoCheckFromXdr {
	destinations: string[];
	hasMemo: boolean;
}

function joinUrl(base: string, path: string): string {
	const b = base.replace(/\/+$/, '');
	const p = path.replace(/^\/+/, '');
	return `${b}/${p}`;
}

function asRecord(value: unknown): HorizonJson {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as HorizonJson;
	}
	return {};
}

/** A Horizon transaction record: an object with successful === true and a non-empty text hash. */
function isTransactionRecord(body: unknown): boolean {
	const record = asRecord(body);
	return (
		record.successful === true && typeof record.hash === 'string' && record.hash.trim() !== ''
	);
}

/** A ledger record that says the transaction failed (successful is exactly false). */
function isFailedRecord(transaction: HorizonJson | undefined): boolean {
	return transaction !== undefined && transaction.successful === false;
}

/**
 * A success answer counts only when its hash is this envelope's (lookup or
 * envelope hash). Otherwise it is rewritten to the uncertain kind `unknown`,
 * with status and body kept and a message that names both hashes.
 */
function successHashCheck(
	submit: SubmitOutcome,
	lookupHash: string,
	envelopeHash: string,
): SubmitOutcome {
	const body = asRecord(submit.body);
	const bodyHash = body.hash != null ? normalizeTxHash(String(body.hash)) : '';
	const ours = normalizeTxHash(lookupHash);
	if (!bodyHash) {
		return {
			...submit,
			kind: 'unknown',
			message: `Horizon answered HTTP ${submit.statusCode ?? 200} without a transaction hash (possible redirect or a body that is not a submit answer); the payment may have landed under hash ${ours}. Use an https:// Horizon URL`,
		};
	}
	if (
		bodyHash !== normalizeTxHash(lookupHash) &&
		bodyHash !== normalizeTxHash(envelopeHash)
	) {
		return {
			...submit,
			kind: 'unknown',
			message: `Horizon answered success for hash ${bodyHash}, not this envelope's hash ${ours} (envelope ${normalizeTxHash(envelopeHash)}); check network passphrase`,
		};
	}
	return submit;
}

/** True when a body carries Horizon's `extras.result_codes` object. */
function hasResultCodes(body: unknown): boolean {
	const codes = asRecord(asRecord(body).extras).result_codes;
	return codes != null && typeof codes === 'object' && !Array.isArray(codes);
}

function headerMap(headers: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headers || typeof headers !== 'object') return out;
	for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
		if (typeof v === 'string') out[k.toLowerCase()] = v;
	}
	return out;
}

/** Read HTTP status from n8n / Axios-shaped errors. */
export function extractHttpStatus(error: unknown): number | undefined {
	if (!error || typeof error !== 'object') return undefined;
	const err = error as Record<string, unknown>;
	const candidates = [
		err.statusCode,
		err.httpCode,
		err.status,
		(err.response as Record<string, unknown> | undefined)?.status,
		((err.cause as Record<string, unknown> | undefined)?.response as Record<string, unknown> | undefined)
			?.status,
	];
	for (const c of candidates) {
		if (typeof c === 'number' && Number.isFinite(c)) return c;
		if (typeof c === 'string' && c.trim() !== '' && Number.isFinite(Number(c))) return Number(c);
	}
	// n8n often only puts the code in the message ("Request failed with status code 404").
	const message = typeof err.message === 'string' ? err.message : '';
	const fromMessage = /status code\s+(\d{3})\b/i.exec(message);
	if (fromMessage) {
		const n = Number(fromMessage[1]);
		if (Number.isFinite(n)) return n;
	}
	return undefined;
}

function extractHttpBody(error: unknown): unknown {
	if (!error || typeof error !== 'object') return undefined;
	const err = error as Record<string, unknown>;
	const response = err.response ?? (err.cause as Record<string, unknown> | undefined)?.response;
	if (response === undefined) return undefined;
	// Axios-shaped: prefer .data (Horizon JSON). Fall back to the response itself.
	if (response && typeof response === 'object' && 'data' in (response as object)) {
		return (response as { data: unknown }).data;
	}
	return response;
}

function formatDetail(record: HorizonJson): string {
	if (typeof record.detail === 'string' && record.detail) return record.detail;
	if (record.extras == null) return '';
	if (typeof record.extras === 'string') return record.extras;
	try {
		return JSON.stringify(record.extras);
	} catch {
		return '[unserializable extras]';
	}
}

function transactionResultCode(body: unknown): string {
	const record = asRecord(body);
	const extras = asRecord(record.extras);
	const codes = asRecord(extras.result_codes);
	return String(codes.transaction ?? '');
}

/**
 * Compact Horizon `extras.result_codes` for user-visible errors (tx + operations).
 * Example: `tx_failed; op_underfunded`.
 */
export function formatResultCodes(body: unknown): string {
	const record = asRecord(body);
	const extras = asRecord(record.extras);
	const codes = asRecord(extras.result_codes);
	const tx = codes.transaction != null ? String(codes.transaction).trim() : '';
	const opsRaw = codes.operations;
	const ops: string[] = [];
	if (Array.isArray(opsRaw)) {
		for (const op of opsRaw) {
			const s = String(op ?? '').trim();
			if (s) ops.push(s);
		}
	} else if (opsRaw != null && String(opsRaw).trim() !== '') {
		ops.push(String(opsRaw).trim());
	}
	const parts: string[] = [];
	if (tx) parts.push(tx);
	if (ops.length === 1) parts.push(ops[0]!);
	else if (ops.length > 1) parts.push(`operations:[${ops.join(',')}]`);
	return parts.join('; ');
}

/**
 * Parse a Stellar amount string to stroops (BigInt), 7 fractional digits.
 * Rejects non-numeric input, negatives, and more than 7 decimal places.
 */
export function amountToStroops(amount: string): bigint {
	const trimmed = amount.trim();
	if (!/^\d+(\.\d+)?$/.test(trimmed)) {
		throw new HorizonTransportError(
			'Invalid amount: use a decimal number such as 12.5 (the value is not repeated)',
			{ kind: 'invalid_amount' },
		);
	}
	const [wholeRaw, fracRaw = ''] = trimmed.split('.');
	if (fracRaw.length > 7) {
		throw new HorizonTransportError('Amount has more than 7 decimal places (the value is not repeated)', {
			kind: 'invalid_amount',
		});
	}
	const whole = wholeRaw === '' ? '0' : wholeRaw;
	const frac = (fracRaw + '0000000').slice(0, 7);
	return BigInt(whole) * 10_000_000n + BigInt(frac);
}

/** @deprecated Prefer amountToStroops; kept as string form of 7-decimal normalize for callers. */
export function normalizeAmount(amount: string): string {
	const stroops = amountToStroops(amount);
	const whole = stroops / 10_000_000n;
	const frac = (stroops % 10_000_000n).toString().padStart(7, '0');
	return `${whole.toString()}.${frac}`;
}

function isNativeAssetCode(code: string | undefined): boolean {
	if (code == null) return true;
	const c = code.trim().toUpperCase();
	return c === '' || c === 'XLM' || c === 'NATIVE';
}

/**
 * Horizon create_account / account_merge never carry asset_type (always XLM).
 * Payment-like ops must use asset_type === 'native' — never trust asset_code === 'XLM'
 * alone (credit assets can reuse that code).
 */
export function opIsNativeAsset(op: HorizonJson): boolean {
	const type = String(op.type ?? '');
	if (type === 'create_account' || type === 'account_merge') return true;
	return op.asset_type === 'native';
}

/** Horizon G-account to query, plus optional muxed id filter. */
export interface AccountRef {
	horizonAccountId: string;
	muxedAddress?: string;
	muxedId?: string;
}

/**
 * Horizon `/accounts/{id}` rejects M-addresses. Decode muxed → G + id.
 * Refuses secret seeds and anything that is not a G or M address (no request, value not echoed).
 */
export function resolveAccountRef(accountId: string): AccountRef {
	const id = accountId.trim();
	if (!id) {
		throw new HorizonTransportError('Account ID is required', { kind: 'invalid_account' });
	}
	// Seed-shaped values must never reach Horizon (URL path would leak the secret).
	if (StrKey.isValidEd25519SecretSeed(id) || /^S[A-Z2-7]{55}$/i.test(id)) {
		throw new HorizonTransportError(
			'Account ID looks like a secret seed; use a G-address or M-address (the value was not sent to Horizon)',
			{ kind: 'invalid_account' },
		);
	}
	if (StrKey.isValidMed25519PublicKey(id)) {
		let mux: ReturnType<typeof MuxedAccount.fromAddress> | undefined;
		let muxFailed = false;
		try {
			mux = MuxedAccount.fromAddress(id, '0');
		} catch {
			muxFailed = true;
		}
		if (muxFailed || !mux) {
			throw new HorizonTransportError('Invalid muxed account ID', {
				kind: 'invalid_account',
			});
		}
		return {
			horizonAccountId: mux.baseAccount().accountId(),
			muxedAddress: mux.accountId(),
			muxedId: String(mux.id()),
		};
	}
	if (!StrKey.isValidEd25519PublicKey(id)) {
		throw new HorizonTransportError(
			'Account ID must be a valid G-address or M-address (not a contract C-address or free text)',
			{ kind: 'invalid_account' },
		);
	}
	return { horizonAccountId: id };
}

/** True when accountId / muxed ref is the receiver of this Horizon operation record. */
export function isInboundToAccount(
	op: HorizonJson,
	accountId: string,
	ref?: AccountRef,
): boolean {
	const type = String(op.type ?? '');
	const muxedAddress = ref?.muxedAddress;
	const muxedId = ref?.muxedId;
	const base = ref?.horizonAccountId ?? accountId;
	if (type === 'payment' || type === 'path_payment_strict_send' || type === 'path_payment_strict_receive') {
		if (muxedAddress) {
			// Muxed id is only unique within a G account — require to === that G.
			if (String(op.to ?? '') !== base) return false;
			if (String(op.to_muxed ?? '') === muxedAddress) return true;
			if (muxedId != null && String(op.to_muxed_id ?? '') === muxedId) return true;
			return false;
		}
		return String(op.to ?? '') === accountId || String(op.to_muxed ?? '') === accountId;
	}
	if (type === 'create_account') {
		// create_account funds the G account, not a muxed customer id.
		if (muxedAddress) return false;
		return String(op.account ?? '') === base;
	}
	if (type === 'account_merge') {
		if (muxedAddress) {
			if (String(op.into ?? '') !== base) return false;
			return (
				String(op.into_muxed ?? '') === muxedAddress ||
				(muxedId != null && String(op.into_muxed_id ?? '') === muxedId)
			);
		}
		return String(op.into ?? '') === accountId;
	}
	if (type === 'invoke_host_function') {
		return ownInboundChanges(op, ref ?? { horizonAccountId: accountId }).gross.length > 0;
	}
	return false;
}

/** One balance change of an `invoke_host_function` row that belongs to the watched account. */
export interface OwnBalanceChange {
	/** Position in the row's `asset_balance_changes`. */
	index: number;
	change: HorizonJson;
	/** Change amount (`gross`) or amount left after same-operation clawback/burn (`net`). */
	amount: string;
}

function changeMuxedId(ch: HorizonJson): string {
	if (ch.destination_muxed_id != null) return String(ch.destination_muxed_id);
	if (ch.to_muxed_id != null) return String(ch.to_muxed_id);
	return '';
}

/** Same asset for netting: native, or a credit asset by code and issuer. */
function balanceChangeAssetKey(ch: HorizonJson): string {
	const assetType = String(ch.asset_type ?? '');
	if (assetType === 'native') return 'native';
	const code = String(ch.asset_code ?? '');
	const issuer = ch.asset_issuer == null ? '' : String(ch.asset_issuer).trim();
	if (!assetType || assetType === 'credit_alphanum4' || assetType === 'credit_alphanum12') {
		return `credit:${code}:${issuer}`;
	}
	return `${assetType}:${code}:${issuer}`;
}

function formatStroops(stroops: bigint): string {
	const whole = stroops / 10_000_000n;
	const frac = (stroops % 10_000_000n).toString().padStart(7, '0');
	return `${whole.toString()}.${frac}`;
}

/**
 * The balance changes of an `invoke_host_function` row that went to the watched account:
 * `transfer`/`mint` changes whose `to` is the watched G and, for an M-address watcher,
 * whose `destination_muxed_id` (or `to_muxed_id`) is the watcher's id.
 *
 * - `gross`: those changes as listed (the inbound row filter uses this view).
 * - `net`: the same changes after subtracting, per asset, the `clawback`/`burn` changes
 *   taken from the watched account in the same operation (`from`, or `to` when `from` is
 *   missing, is the watched G; for an M-address watcher with the same muxed id). The clawed
 *   amount comes off the first own change of that asset, then the next; a change brought
 *   to zero is dropped. Changes whose amount does not parse are left out of `net`.
 *
 * The Trigger items and Check Paid both read `net`, so they agree on what was received.
 */
export function ownInboundChanges(
	op: HorizonJson,
	ref: AccountRef,
): { gross: OwnBalanceChange[]; net: OwnBalanceChange[] } {
	const gross: OwnBalanceChange[] = [];
	const net: OwnBalanceChange[] = [];
	const changes = op.asset_balance_changes;
	if (!Array.isArray(changes)) return { gross, net };

	const isWatched = (address: string, ch: HorizonJson): boolean => {
		if (address !== ref.horizonAccountId) return false;
		if (!ref.muxedAddress) return true;
		return ref.muxedId != null && changeMuxedId(ch) === ref.muxedId;
	};

	const inbound: Array<{ index: number; change: HorizonJson; key: string; stroops: bigint }> = [];
	const taken = new Map<string, bigint>();
	changes.forEach((raw, index) => {
		const ch = asRecord(raw);
		const chType = String(ch.type ?? '');
		if (chType === 'transfer' || chType === 'mint') {
			if (!isWatched(String(ch.to ?? ''), ch)) return;
			gross.push({ index, change: ch, amount: String(ch.amount ?? '') });
			let stroops: bigint;
			try {
				stroops = amountToStroops(String(ch.amount ?? ''));
			} catch {
				return;
			}
			inbound.push({ index, change: ch, key: balanceChangeAssetKey(ch), stroops });
		} else if (chType === 'clawback' || chType === 'burn') {
			if (!isWatched(String(ch.from ?? ch.to ?? ''), ch)) return;
			let stroops: bigint;
			try {
				stroops = amountToStroops(String(ch.amount ?? ''));
			} catch {
				return;
			}
			const key = balanceChangeAssetKey(ch);
			taken.set(key, (taken.get(key) ?? 0n) + stroops);
		}
	});

	for (const own of inbound) {
		const left = taken.get(own.key) ?? 0n;
		const cut = left < own.stroops ? left : own.stroops;
		if (cut > 0n) taken.set(own.key, left - cut);
		const remaining = own.stroops - cut;
		if (remaining <= 0n) continue;
		net.push({ index: own.index, change: own.change, amount: formatStroops(remaining) });
	}
	return { gross, net };
}

export function normalizeTxHash(hash: string): string {
	let h = hash.trim().toLowerCase();
	if (h.startsWith('0x')) h = h.slice(2);
	return h;
}

/** Reject empty / non-64-hex transaction hashes before calling Horizon. */
export function assertTxHash(hash: string): string {
	const normalized = normalizeTxHash(hash);
	if (!/^[0-9a-f]{64}$/.test(normalized)) {
		throw new HorizonTransportError(
			'Invalid transaction hash: use 64 hex characters (the value is not repeated)',
			{ kind: 'invalid_hash' },
		);
	}
	return normalized;
}

/**
 * Decode a signed transaction XDR and collect SEP-29 destinations + memo presence.
 * Uses the packaged `/base` bundle (no Horizon client). Does not sign.
 */
export function extractMemoCheckFromXdr(
	xdrBase64: string,
	networkPassphrase: string,
): MemoCheckFromXdr {
	const parsed = TransactionBuilder.fromXDR(xdrBase64, networkPassphrase) as {
		innerTransaction?: {
			operations: Array<{ type: string; destination?: string }>;
			memo?: { type: string };
		};
		operations?: Array<{ type: string; destination?: string }>;
		memo?: { type: string };
	};
	const tx = parsed.innerTransaction ?? parsed;
	const operations = Array.isArray(tx.operations) ? tx.operations : [];
	const destinations: string[] = [];
	for (const op of operations) {
		const type = String(op.type ?? '');
		// createAccount destinations cannot exist on Horizon yet — omit from SEP-29.
		if (
			type === 'payment' ||
			type === 'pathPaymentStrictSend' ||
			type === 'pathPaymentStrictReceive' ||
			type === 'accountMerge'
		) {
			const destination = op.destination;
			if (typeof destination === 'string' && destination.length > 0) {
				destinations.push(destination);
			}
		}
	}
	const hasMemo = memoRecordHasPayload(tx.memo);
	return { destinations, hasMemo };
}

/** Non-empty memo payload only (empty text / id 0 do not satisfy SEP-29). */
function memoRecordHasPayload(memo: { type?: string; value?: unknown } | undefined): boolean {
	if (memo == null) return false;
	const type = memo.type != null ? String(memo.type) : 'none';
	if (type === 'none' || type === '') return false;
	if (type === 'text') {
		const value = memo.value;
		if (typeof value === 'string') return value.trim().length > 0;
		if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value.length > 0;
		return false;
	}
	if (type === 'id') {
		const value = String(memo.value ?? '').trim();
		return value !== '' && value !== '0';
	}
	if (type === 'hash' || type === 'return') {
		const value = memo.value;
		if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
			return Array.from(value as Uint8Array).some((byte) => byte !== 0);
		}
		if (typeof value === 'string') {
			const trimmed = value.trim();
			return trimmed.length > 0 && !/^0+$/.test(trimmed);
		}
		return false;
	}
	return false;
}

/**
 * Envelope hash + lookup hash from XDR.
 * Fee-bump: Horizon error-handling guide polls the **inner** hash; envelope hash is the wrapper.
 */
export function hashesFromXdr(
	xdrBase64: string,
	networkPassphrase: string,
): { envelopeHash: string; lookupHash: string } {
	const parsed = TransactionBuilder.fromXDR(xdrBase64, networkPassphrase) as {
		hash: () => Buffer | Uint8Array;
		innerTransaction?: { hash: () => Buffer | Uint8Array };
	};
	const envelopeHash = Buffer.from(parsed.hash()).toString('hex');
	const lookupHash = parsed.innerTransaction
		? Buffer.from(parsed.innerTransaction.hash()).toString('hex')
		: envelopeHash;
	return { envelopeHash, lookupHash };
}

type Bytes = Buffer | Uint8Array;
/**
 * A decoded signature field: in the bundled SDK a wrapper `{ value: bytes }`;
 * in XDR-accessor shapes a function returning bytes; plain bytes are taken too.
 */
type SignatureFieldValue = Bytes | { value?: unknown } | (() => unknown);
type DecodedSignature = { hint?: SignatureFieldValue; signature?: SignatureFieldValue };

function signatureField(field: SignatureFieldValue | undefined): Bytes | undefined {
	let value: unknown = typeof field === 'function' ? field() : field;
	if (value !== null && typeof value === 'object' && !(value instanceof Uint8Array)) {
		value = (value as { value?: unknown }).value;
	}
	return value instanceof Uint8Array ? value : undefined;
}
type DecodedForSignatures = {
	hash: () => Buffer | Uint8Array;
	signatures?: unknown[];
	source?: string;
	feeSource?: string;
	operations?: Array<{ source?: string | null }>;
	innerTransaction?: DecodedForSignatures;
};

function sameBytes(a: Buffer | Uint8Array, b: Buffer | Uint8Array): boolean {
	return Buffer.from(a).equals(Buffer.from(b));
}

/**
 * Signatures on one transaction whose hint names one of `keys`, checked against
 * that transaction's hash. Returns how many were checked and how many failed.
 */
function checkNamedSignatures(
	tx: DecodedForSignatures,
	keys: string[],
): { checked: number; failed: number } {
	const signers = [...new Set(keys)]
		.map((g) => {
			try {
				return Keypair.fromPublicKey(extractBaseAddress(g));
			} catch {
				return undefined;
			}
		})
		.filter((kp): kp is NonNullable<typeof kp> => kp !== undefined);
	const hash = tx.hash();
	let checked = 0;
	let failed = 0;
	for (const raw of tx.signatures ?? []) {
		const sig = (raw ?? {}) as DecodedSignature;
		const hint = signatureField(sig.hint);
		const signature = signatureField(sig.signature);
		if (hint === undefined || signature === undefined) continue;
		for (const kp of signers) {
			if (!sameBytes(kp.signatureHint(), hint)) continue;
			checked += 1;
			if (!kp.verify(Buffer.from(hash), Buffer.from(signature))) failed += 1;
		}
	}
	return { checked, failed };
}

/**
 * Refuse an envelope that was signed for another network than `networkPassphrase`.
 *
 * A signature covers the transaction hash, and the hash includes the network
 * passphrase. Each signature whose hint names the transaction source, an
 * operation source or (fee-bump) the fee source is verified against the hash
 * made with `networkPassphrase`; one that fails means the envelope was signed
 * for a different network. Signatures from keys the envelope does not name are
 * not judged here (the network answers for them). Local only: no request.
 */
export function assertSignedForNetwork(xdrBase64: string, networkPassphrase: string): void {
	const outer = TransactionBuilder.fromXDR(xdrBase64, networkPassphrase) as unknown as DecodedForSignatures;
	const parts: Array<{ tx: DecodedForSignatures; keys: string[] }> = [];
	const named = (tx: DecodedForSignatures): string[] => [
		...(typeof tx.source === 'string' ? [tx.source] : []),
		...(tx.operations ?? [])
			.map((op) => op?.source)
			.filter((g): g is string => typeof g === 'string' && g !== ''),
	];
	if (outer.innerTransaction !== undefined) {
		parts.push({ tx: outer.innerTransaction, keys: named(outer.innerTransaction) });
		parts.push({ tx: outer, keys: typeof outer.feeSource === 'string' ? [outer.feeSource] : [] });
	} else {
		parts.push({ tx: outer, keys: named(outer) });
	}
	for (const part of parts) {
		if (checkNamedSignatures(part.tx, part.keys).failed > 0) {
			throw new HorizonTransportError(
				'The transaction was signed for a different network than this Stellar API credential (a signature does not match the hash for its network passphrase). Nothing was sent to Horizon. Submit it with a credential for the network it was signed on, or sign it again for this network.',
				{ kind: 'network_mismatch' },
			);
		}
	}
}

/** Network hash of the outer envelope (hex). Prefer {@link hashesFromXdr} for fee-bumps. */
export function hashFromXdr(xdrBase64: string, networkPassphrase: string): string {
	return hashesFromXdr(xdrBase64, networkPassphrase).envelopeHash;
}

/**
 * Whether a Horizon transaction JSON identity intersects the intended hashes.
 * Collects top-level `hash` plus fee-bump `inner_transaction.hash` /
 * `fee_bump_transaction.hash` (Horizon fee-bump resource shape). Missing or
 * non-overlapping identity must not authorize settlement (F07).
 */
export function lookupResponseMatchesIdentity(
	transaction: HorizonJson | undefined,
	allowedHashes: readonly string[],
): boolean {
	if (!transaction) return false;
	const allowed = new Set(
		allowedHashes.map((h) => normalizeTxHash(h)).filter((h) => h.length > 0),
	);
	if (allowed.size === 0) return false;

	const candidates: string[] = [];
	if (transaction.hash != null && String(transaction.hash).trim() !== '') {
		candidates.push(normalizeTxHash(String(transaction.hash)));
	}
	const inner = asRecord(transaction.inner_transaction);
	if (inner.hash != null && String(inner.hash).trim() !== '') {
		candidates.push(normalizeTxHash(String(inner.hash)));
	}
	const bump = asRecord(transaction.fee_bump_transaction);
	if (bump.hash != null && String(bump.hash).trim() !== '') {
		candidates.push(normalizeTxHash(String(bump.hash)));
	}
	if (candidates.length === 0) return false;
	return candidates.some((h) => allowed.has(h));
}

function assetChangeMatches(
	ch: HorizonJson,
	nativeWanted: boolean,
	wantCode: string,
	wantIssuer: string,
): boolean {
	if (nativeWanted) return ch.asset_type === 'native';
	const assetType = String(ch.asset_type ?? '');
	if (assetType && assetType !== 'credit_alphanum4' && assetType !== 'credit_alphanum12') {
		return false;
	}
	const code = String(ch.asset_code ?? '');
	const issuer = ch.asset_issuer == null ? '' : String(ch.asset_issuer).trim();
	return code === wantCode && issuer === wantIssuer;
}

/**
 * Match a Soroban/SAC transfer on invoke_host_function via asset_balance_changes.
 * Sums the watched account's own changes of the wanted asset after same-operation
 * clawback/burn ({@link ownInboundChanges}, `net` view, the same rule the Trigger items use)
 * and compares the sum with the wanted amount. Muxed queries require
 * destination_muxed_id / to_muxed_id on the change (G-only otherwise).
 */
export function matchInvokeHostTransfer(
	op: HorizonJson,
	ref: AccountRef,
	wantStroops: bigint,
	nativeWanted: boolean,
	wantCode: string,
	wantIssuer: string,
): boolean {
	if (wantStroops <= 0n) return false;
	let received = 0n;
	for (const own of ownInboundChanges(op, ref).net) {
		if (!assetChangeMatches(own.change, nativeWanted, wantCode, wantIssuer)) continue;
		received += amountToStroops(own.amount);
	}
	return received === wantStroops;
}

/** Horizon often returns opaque "resource at the url … was not found" — prefer our copy. */
function isGenericHorizonDetail(detail: string): boolean {
	const d = detail.trim().toLowerCase();
	if (!d) return true;
	if (d === 'not found' || d === 'resource missing') return true;
	if (d.includes('resource at the url')) return true;
	if (/^request failed with status code\s+\d{3}\b/.test(d)) return true;
	return false;
}

/**
 * Humanize Horizon HTTP failures for Get Account / Get Transaction / reads
 * (same spirit as Build’s English refuse messages). Prefer Horizon detail when
 * it names the fix (e.g. Account ID must start with G); otherwise use ours.
 */
function formatHorizonHttpError(
	statusCode: number | undefined,
	body: unknown,
	fallback: string,
	opts: { resource?: 'account' | 'transaction' | 'generic' } = {},
): { message: string; kind: string } {
	const record = asRecord(body);
	const rawDetail =
		typeof record.detail === 'string' && record.detail
			? record.detail
			: typeof record.title === 'string' && record.title
				? record.title
				: '';
	const detail = rawDetail && !isGenericHorizonDetail(rawDetail) ? rawDetail : '';
	const resource = opts.resource ?? 'generic';
	if (statusCode === 404) {
		const byResource =
			resource === 'account'
				? 'This account does not exist on this Horizon network yet (HTTP 404). Check Account ID and network (Testnet vs Public), or fund the account.'
				: resource === 'transaction'
					? 'No transaction with this hash on this Horizon (HTTP 404). Check the hash and network.'
					: 'This account or resource does not exist on this Horizon network yet (HTTP 404)';
		return {
			message: detail || byResource,
			kind: 'not_found',
		};
	}
	if (statusCode === 400) {
		return {
			message:
				detail ||
				'Horizon rejected the request (HTTP 400). Check Account ID format and Search Limit (max 200).',
			kind: 'bad_request',
		};
	}
	if (statusCode === 429) {
		return {
			message: detail || 'Horizon rate limit reached (HTTP 429). Wait and retry.',
			kind: 'rate_limited',
		};
	}
	if (statusCode != null && statusCode >= 500) {
		return {
			message: detail || `Horizon server error (HTTP ${statusCode})`,
			kind: 'server_error',
		};
	}
	return {
		message: detail || fallback,
		kind: 'network_error',
	};
}

/**
 * Horizon client replacement: all network I/O goes through n8n's httpRequest.
 * It does not use the SDK's Horizon client or timer globals; delays use n8n's sleep.
 */
/** Exclusive lower bound for Check Paid since/reuse filters (H-REUSE). */
export type CheckPaidSinceBound = {
	/** Only match ops with created_at strictly after this instant (ms). */
	afterCreatedAtMs?: number;
	/** Only match ops with paging_token strictly after this Horizon cursor. */
	afterPagingToken?: string;
	/** Never match these transaction hashes (normalized lowercase hex). */
	excludeHashes: Set<string>;
	/**
	 * Never match these Horizon operation ids (N9: two equal payments in one tx
	 * must be distinguishable; hash-only exclusion collapses them).
	 */
	excludeOperationIds: Set<string>;
};

/**
 * Parse Received After: ISO-8601 datetime, or unix seconds / milliseconds as a number string.
 */
export function parseReceivedAfterMs(raw: string): number {
	const s = raw.trim();
	if (!s) {
		throw new HorizonTransportError('Received After is empty', { kind: 'invalid_parameter' });
	}
	if (/^-?\d+(\.\d+)?$/.test(s)) {
		const n = Number(s);
		if (!Number.isFinite(n)) {
			throw new HorizonTransportError('Received After must be a finite unix time or ISO-8601', {
				kind: 'invalid_parameter',
			});
		}
		// Distinguish seconds vs ms: values below 1e12 are treated as seconds.
		const ms = Math.abs(n) < 1e12 ? Math.trunc(n * 1000) : Math.trunc(n);
		return ms;
	}
	const ms = Date.parse(s);
	if (!Number.isFinite(ms)) {
		throw new HorizonTransportError(
			'Received After must be ISO-8601 (e.g. 2026-12-01T00:00:00Z) or unix seconds',
			{ kind: 'invalid_parameter' },
		);
	}
	return ms;
}

/** Horizon paging tokens: numeric BigInt compare when possible, else lexicographic. */
export function isPagingTokenAfter(candidate: string, since: string): boolean {
	const a = candidate.trim();
	const b = since.trim();
	if (!a || !b) return false;
	if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
		try {
			return BigInt(a) > BigInt(b);
		} catch {
			return a > b;
		}
	}
	return a > b;
}

/**
 * Whether this payment op is allowed under the since bound (not excluded / not too old).
 * Does not by itself decide early-stop; see {@link isAtOrBeforeCheckPaidSinceBound}.
 */
export function paymentPassesCheckPaidSince(op: HorizonJson, bound: CheckPaidSinceBound): boolean {
	const opId = op.id != null ? String(op.id).trim() : '';
	if (opId && bound.excludeOperationIds.has(opId)) {
		return false;
	}
	const hashRaw = op.transaction_hash != null ? String(op.transaction_hash) : '';
	if (hashRaw) {
		const hash = normalizeTxHash(hashRaw);
		if (/^[0-9a-f]{64}$/.test(hash) && bound.excludeHashes.has(hash)) {
			return false;
		}
	}
	if (bound.afterPagingToken) {
		const token = op.paging_token != null ? String(op.paging_token) : '';
		if (!token || !isPagingTokenAfter(token, bound.afterPagingToken)) {
			return false;
		}
	}
	if (bound.afterCreatedAtMs != null) {
		const createdMs = Date.parse(String(op.created_at ?? ''));
		if (!Number.isFinite(createdMs) || createdMs <= bound.afterCreatedAtMs) {
			return false;
		}
	}
	return true;
}

/**
 * True when, scanning newest-first, this record is at or older than the since bound
 * so further (older) records cannot match either.
 */
export function isAtOrBeforeCheckPaidSinceBound(
	op: HorizonJson,
	bound: CheckPaidSinceBound,
): boolean {
	if (bound.afterPagingToken && op.paging_token != null) {
		const token = String(op.paging_token);
		if (token === bound.afterPagingToken || !isPagingTokenAfter(token, bound.afterPagingToken)) {
			return true;
		}
	}
	if (bound.afterCreatedAtMs != null && op.created_at != null) {
		const createdMs = Date.parse(String(op.created_at));
		if (Number.isFinite(createdMs) && createdMs <= bound.afterCreatedAtMs) {
			return true;
		}
	}
	return false;
}

export class HorizonTransport {
	private readonly httpRequest: HttpRequestFn;
	private readonly horizonUrl: string;
	private readonly lookupDelayMs: number;
	private readonly lookupAttempts: number;

	constructor(opts: HorizonTransportOptions) {
		this.httpRequest = opts.httpRequest;
		this.horizonUrl = normalizeHorizonUrl(opts.horizonUrl);
		this.lookupDelayMs = opts.lookupDelayMs ?? 2000;
		this.lookupAttempts = opts.lookupAttempts ?? 5;
	}

	/**
	 * JSON GET/POST helper. Submit paths use {@link requestForm} instead.
	 * Never throws inside a catch (eslint require-node-api-error).
	 */
	private async request(options: {
		path: string;
		method?: string;
		body?: unknown;
		qs?: Record<string, string | number | boolean | undefined>;
		returnFullResponse?: boolean;
		ignoreHttpStatusErrors?: boolean;
		timeout?: number;
	}): Promise<unknown> {
		const url = joinUrl(this.horizonUrl, options.path);
		let caught: unknown;
		try {
			return await this.httpRequest({
				url,
				method: options.method ?? 'GET',
				body: options.body,
				qs: options.qs,
				json: true,
				headers: { Accept: 'application/json' },
				returnFullResponse: options.returnFullResponse,
				ignoreHttpStatusErrors: options.ignoreHttpStatusErrors,
				timeout: options.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS,
			});
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			const statusCode = extractHttpStatus(caught);
			const body = extractHttpBody(caught);
			// Never pass the low-level text through: it can hold the URL host.
			const formatted = formatHorizonHttpError(
				statusCode,
				body,
				statusCode != null
					? `${'Horizon request failed'} (HTTP ${statusCode})`
					: networkFailureText(caught),
			);
			throw new HorizonTransportError(formatted.message, {
				statusCode,
				body,
				kind: formatted.kind,
			});
		}
		throw new HorizonTransportError('Horizon request failed', { kind: 'network_error' });
	}

	/**
	 * Horizon submit body: application/x-www-form-urlencoded `tx=<xdr>`
	 * (SDK server.js). JSON bodies get HTTP 415.
	 */
	private async requestForm(options: {
		path: string;
		xdrBase64: string;
		returnFullResponse?: boolean;
		ignoreHttpStatusErrors?: boolean;
		timeout?: number;
	}): Promise<unknown> {
		const url = joinUrl(this.horizonUrl, options.path);
		const body = `tx=${encodeURIComponent(options.xdrBase64)}`;
		let caught: unknown;
		try {
			return await this.httpRequest({
				url,
				method: 'POST',
				body,
				json: false,
				headers: {
					Accept: 'application/json',
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				returnFullResponse: options.returnFullResponse,
				ignoreHttpStatusErrors: options.ignoreHttpStatusErrors,
				// Same ~30s default as reads so a stuck Horizon cannot hold Sign/Submit for 5 minutes.
				timeout: options.timeout ?? DEFAULT_REQUEST_TIMEOUT_MS,
			});
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			const statusCode = extractHttpStatus(caught);
			const body = extractHttpBody(caught);
			// Never pass the low-level text through: it can hold the URL host.
			const formatted = formatHorizonHttpError(
				statusCode,
				body,
				statusCode != null
					? `${'Horizon submit failed'} (HTTP ${statusCode})`
					: networkFailureText(caught),
			);
			throw new HorizonTransportError(formatted.message, {
				statusCode,
				body,
				kind: formatted.kind,
			});
		}
		throw new HorizonTransportError('Horizon submit failed', { kind: 'network_error' });
	}

	/** GET /accounts/{id} (muxed M… decoded to underlying G). */
	async getAccount(accountId: string): Promise<HorizonJson> {
		const ref = resolveAccountRef(accountId);
		let body: unknown;
		let caught: unknown;
		try {
			body = await this.request({
				path: `accounts/${encodeURIComponent(ref.horizonAccountId)}`,
			});
		} catch (error) {
			caught = error;
		}
		// Remap outside catch (eslint require-node-api-error).
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
				throw new HorizonTransportError(
					'This account does not exist on this Horizon network yet (HTTP 404). Check Account ID and network (Testnet vs Public), or fund the account.',
					{ kind: 'not_found', statusCode: 404, body: caught.body },
				);
			}
			if (caught instanceof HorizonTransportError) {
				throw caught;
			}
			throw new HorizonTransportError(
				networkFailureText(caught),
				{
					statusCode: extractHttpStatus(caught),
					body: extractHttpBody(caught),
					kind: 'network_error',
				},
			);
		}
		if (!body || typeof body !== 'object' || Array.isArray(body)) {
			throw new HorizonTransportError(
				'This address did not answer like Horizon (account: expected a JSON account object)',
				{ kind: 'invalid_horizon_response', body },
			);
		}
		const record = body as HorizonJson;
		const looksLikeAccount =
			record.id != null ||
			record.account_id != null ||
			record.sequence != null ||
			record.balances != null ||
			record.data != null ||
			record.data_attr != null;
		if (!looksLikeAccount) {
			throw new HorizonTransportError(
				'This address did not answer like Horizon (account: missing id/balances/data)',
				{ kind: 'invalid_horizon_response', body },
			);
		}
		return asRecord(body);
	}

	/** GET /accounts/{id}/payments (muxed M… decoded to underlying G). */
	async getPayments(
		accountId: string,
		qs: Record<string, string | number | boolean | undefined> = {},
	): Promise<HorizonJson> {
		const ref = resolveAccountRef(accountId);
		const body = await this.request({
			path: `accounts/${encodeURIComponent(ref.horizonAccountId)}/payments`,
			qs,
		});
		// Validate shape; callers that need the array use requireHorizonRecords.
		requireHorizonRecords(body, 'payments');
		return asRecord(body);
	}

	/**
	 * Get Payments for an M-address: the newest `limit` payments to that muxed customer.
	 *
	 * Horizon lists payments per G account, so the customer's rows can sit behind many
	 * rows of other customers. Reads pages of {@link MUXED_PAYMENTS_PAGE_SIZE} rows,
	 * newest first (`join=transactions`), keeping rows inbound to the customer
	 * ({@link isInboundToAccount}), until it has `limit` rows, a page comes back short or
	 * empty (the history ended), or it has read `maxPages` pages. In the last case it
	 * throws, naming the pages read and how many of `limit` it found, rather than return
	 * a shorter list that looks complete. Returns Horizon's raw rows; the caller enriches
	 * them. Used by the Get Payments node only.
	 */
	async getMuxedPayments(
		ref: AccountRef,
		limit: number,
		maxPages = MUXED_PAYMENTS_MAX_PAGES,
	): Promise<HorizonJson[]> {
		if (!ref.muxedAddress) {
			throw new HorizonTransportError('getMuxedPayments needs an M-address', {
				kind: 'invalid_account',
			});
		}
		const found: HorizonJson[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < maxPages; page++) {
			const qs: Record<string, string | number | boolean | undefined> = {
				order: 'desc',
				limit: MUXED_PAYMENTS_PAGE_SIZE,
				join: 'transactions',
			};
			if (cursor) qs.cursor = cursor;
			const body = await this.getPayments(ref.horizonAccountId, qs);
			const records = requireHorizonRecords(body, 'getPayments');
			for (const op of records) {
				if (!isInboundToAccount(op, ref.horizonAccountId, ref)) continue;
				found.push(op);
				if (found.length >= limit) return found;
			}
			if (records.length < MUXED_PAYMENTS_PAGE_SIZE) return found;
			const last = records[records.length - 1]!;
			const next = last.paging_token != null ? String(last.paging_token) : undefined;
			if (!next || next === cursor) return found;
			cursor = next;
		}
		throw new HorizonTransportError(
			`Get Payments read the newest ${maxPages} pages (${maxPages * MUXED_PAYMENTS_PAGE_SIZE} payments) of the base account of this M-address and found ${found.length} of the ${limit} payments to it that Limit asks for. Lower Limit, or read the base G-address and filter by muxed id.`,
			{ kind: 'search_exhausted' },
		);
	}

	/** GET /transactions/{hash} (normalized lowercase hex, no 0x). */
	async getTransaction(hash: string): Promise<HorizonJson> {
		const normalized = assertTxHash(hash);
		let body: unknown;
		let caught: unknown;
		try {
			body = await this.request({
				path: `transactions/${encodeURIComponent(normalized)}`,
			});
		} catch (error) {
			caught = error;
		}
		// Remap outside catch (eslint require-node-api-error).
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
				throw new HorizonTransportError(
					'No transaction with this hash on this Horizon (HTTP 404). Check the hash and network.',
					{ kind: 'not_found', statusCode: 404, body: caught.body },
				);
			}
			if (caught instanceof HorizonTransportError) {
				throw caught;
			}
			throw new HorizonTransportError(
				networkFailureText(caught),
				{
					statusCode: extractHttpStatus(caught),
					body: extractHttpBody(caught),
					kind: 'network_error',
				},
			);
		}
		return asRecord(body);
	}

	/** GET /fee_stats */
	async getFeeStats(): Promise<HorizonJson> {
		const body = await this.request({ path: 'fee_stats' });
		return asRecord(body);
	}

	/**
	 * Suggested inclusive fee (stroops) from fee_stats.
	 * Uses max(last_ledger_base_fee, fee_charged.p50) so congestion is not ignored,
	 * floored at 100 stroops per operation.
	 *
	 * Optional `maxFee` caps the result (Build passes the Wallet Maximum Fee default
	 * so empty Fee + default Sign policy succeed together). Cap is applied after the
	 * floor; a cap below 100 can yield a sub-minimum fee (callers that own the cap
	 * should keep it ≥ 100).
	 */
	async suggestFee(
		operations = 1,
		opts: { maxFee?: number } = {},
	): Promise<string> {
		const stats = await this.getFeeStats();
		const last = stats.last_ledger_base_fee;
		const baseRaw =
			typeof last === 'number' ? last : typeof last === 'string' ? Number(last) : 100;
		const base = Number.isFinite(baseRaw) ? Math.floor(baseRaw) : 100;
		const charged = asRecord(stats.fee_charged);
		const p50Raw = charged.p50;
		const p50 =
			typeof p50Raw === 'number'
				? p50Raw
				: typeof p50Raw === 'string'
					? Number(p50Raw)
					: NaN;
		const perOp = Math.max(100, base, Number.isFinite(p50) ? Math.floor(p50) : 0);
		let total = perOp * Math.max(1, operations);
		const cap = opts.maxFee;
		if (cap !== undefined && Number.isFinite(cap) && cap > 0) {
			total = Math.min(total, Math.floor(cap));
		}
		return String(total);
	}

	/**
	 * Time-bound helper for callers building transactions.
	 * maxTime 0 means "no upper bound" on Stellar; this helper refuses that default
	 * unless allowOpenEnded is true.
	 * Transport helper for later build/sign cuts; not yet exposed as a Stellar node operation.
	 */
	makeTimeBounds(
		minTime: number,
		maxTime: number,
		opts: { allowOpenEnded?: boolean } = {},
	): { minTime: number; maxTime: number } {
		if (!opts.allowOpenEnded && maxTime === 0) {
			throw new HorizonTransportError(
				'Refusing open-ended time bounds (maxTime=0); pass allowOpenEnded or a positive maxTime',
				{ kind: 'invalid_time_bounds' },
			);
		}
		return { minTime, maxTime };
	}

	/**
	 * Check Paid: successful inbound payment / path / create_account / contract transfer
	 * matching amount/asset/memo. Muxed M… queries the G account and filters muxed id.
	 * account_merge skipped (no amount on Horizon). Native = create_account or asset_type native.
	 *
	 * Optional since filters (H-REUSE): Received After / Since Transaction Hash / Since Cursor
	 * and excludeTransactionHashes — a payment already used (or older than the bound) cannot
	 * mark a later order paid.
	 */
	async checkPaid(params: {
		accountId: string;
		amount: string;
		assetCode?: string;
		assetIssuer?: string;
		memo?: string;
		/** Horizon memo_type; required when memo is set (no default guess). */
		memoType?: string;
		limit?: number;
		maxPages?: number;
		/** ISO-8601 or unix seconds; only match ops with created_at strictly after. */
		receivedAfter?: string;
		/** Exclude this tx and anything at/before its created_at. */
		sinceTransactionHash?: string;
		/** Horizon payment paging_token; only match strictly newer tokens. */
		sinceCursor?: string;
		/**
		 * Extra transaction hashes never to match (Since Transaction Hash semantics /
		 * whole-tx exclusion). Prefer {@link excludeOperationIds} for per-execute reuse
		 * so two equal payments in one transaction can each mark an order paid (N9).
		 */
		excludeTransactionHashes?: string[];
		/** Extra Horizon operation ids never to match (per-execute reuse; N9). */
		excludeOperationIds?: string[];
	}): Promise<{ paid: boolean; match?: HorizonJson; searchExhausted?: boolean }> {
		const pageSize = params.limit ?? 50;
		const maxPages = params.maxPages ?? 5;
		const wantStroops = amountToStroops(params.amount);
		if (wantStroops <= 0n) {
			throw new HorizonTransportError('Amount must be greater than zero', {
				kind: 'invalid_amount',
			});
		}
		const nativeWanted = isNativeAssetCode(params.assetCode);
		const wantCode = params.assetCode?.trim() ?? '';
		const wantIssuer = params.assetIssuer?.trim() ?? '';
		if (nativeWanted && wantIssuer) {
			throw new HorizonTransportError(
				'assetIssuer must be empty when assetCode is XLM/native',
				{ kind: 'invalid_asset' },
			);
		}
		if (!nativeWanted && !wantIssuer) {
			throw new HorizonTransportError(
				'assetIssuer is required when assetCode is not XLM/native',
				{ kind: 'invalid_asset' },
			);
		}
		const ref = resolveAccountRef(params.accountId);
		const memoWanted = params.memo != null ? String(params.memo) : undefined;
		const memoTypeWanted =
			memoWanted !== undefined ? params.memoType?.trim() || undefined : undefined;
		if (memoWanted !== undefined && !memoTypeWanted) {
			throw new HorizonTransportError(
				'memoType is required when memo is set (text, id, hash, or return)',
				{ kind: 'invalid_memo' },
			);
		}
		if (memoTypeWanted && !CHECK_PAID_MEMO_TYPES.has(memoTypeWanted)) {
			throw new HorizonTransportError(
				'Memo Type must be text, id, hash, or return (the value is not repeated)',
				{ kind: 'invalid_memo' },
			);
		}
		// Validate hash/return format up front (refuse garbage instead of silent unpaid).
		if (
			memoWanted !== undefined &&
			(memoTypeWanted === 'hash' || memoTypeWanted === 'return')
		) {
			normalizeHashReturnMemoInput(memoWanted);
		}

		const sinceBound = await this.resolveCheckPaidSinceBound(params);
		let cursor: string | undefined;
		let lastPageFull = false;

		for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
			const qs: Record<string, string | number | boolean | undefined> = {
				limit: pageSize,
				order: 'desc',
				join: 'transactions',
			};
			if (cursor) qs.cursor = cursor;
			let page: HorizonJson | undefined;
			let pageError: unknown;
			try {
				page = await this.getPayments(ref.horizonAccountId, qs);
			} catch (error) {
				pageError = error;
			}
			if (pageError !== undefined) {
				// Unfunded / missing account: definite unpaid, not a hard failure for Check Paid.
				if (pageError instanceof HorizonTransportError && pageError.statusCode === 404) {
					return { paid: false };
				}
				if (pageError instanceof HorizonTransportError) {
					throw pageError;
				}
				throw new HorizonTransportError(
					networkFailureText(pageError),
					{
						statusCode: extractHttpStatus(pageError),
						body: extractHttpBody(pageError),
						kind: 'network_error',
					},
				);
			}
			if (!page) {
				throw new HorizonTransportError('Check Paid payments request returned no body', {
					kind: 'network_error',
				});
			}
			const records = requireHorizonRecords(page, 'checkPaid');
			if (records.length === 0) {
				return { paid: false };
			}
			lastPageFull = records.length >= pageSize;

			for (const op of records) {
				// Desc order: once we reach/pass the since bound, older pages cannot match.
				if (isAtOrBeforeCheckPaidSinceBound(op, sinceBound)) {
					return { paid: false };
				}
				if (!paymentPassesCheckPaidSince(op, sinceBound)) {
					continue;
				}

				const type = String(op.type ?? '');
				if (type === 'account_merge') continue;
				if (op.transaction_successful !== true) continue;

				let amountMatched = false;
				if (type === 'invoke_host_function') {
					if (
						!matchInvokeHostTransfer(op, ref, wantStroops, nativeWanted, wantCode, wantIssuer)
					) {
						continue;
					}
					amountMatched = true;
				} else {
					if (!PAYMENT_LIKE_OPS.has(type) && type !== 'create_account') continue;
					if (!isInboundToAccount(op, ref.horizonAccountId, ref)) continue;

					let gotStroops: bigint;
					try {
						gotStroops = amountToStroops(String(op.amount ?? op.starting_balance ?? ''));
					} catch {
						continue;
					}
					if (gotStroops !== wantStroops) continue;

					if (nativeWanted) {
						if (!opIsNativeAsset(op)) continue;
					} else {
						const assetType = String(op.asset_type ?? '');
						if (
							assetType !== 'credit_alphanum4' &&
							assetType !== 'credit_alphanum12'
						) {
							continue;
						}
						const code = String(op.asset_code ?? '');
						const issuer = op.asset_issuer == null ? '' : String(op.asset_issuer).trim();
						if (code !== wantCode) continue;
						if (issuer !== wantIssuer) continue;
					}
					amountMatched = true;
				}
				if (!amountMatched) continue;

				if (memoWanted !== undefined && memoTypeWanted) {
					const tx = asRecord(op.transaction);
					const memoType = tx.memo_type != null ? String(tx.memo_type) : '';
					if (memoType !== memoTypeWanted) continue;
					const memo = tx.memo != null ? String(tx.memo) : '';
					if (memoTypeWanted === 'hash' || memoTypeWanted === 'return') {
						if (!hashReturnMemoMatches(memoWanted, memo)) continue;
					} else if (memoTypeWanted === 'id') {
						try {
							if (BigInt(memo) !== BigInt(memoWanted)) continue;
						} catch {
							continue;
						}
					} else if (memo.trim() !== memoWanted.trim()) {
						// Text memos: trim both ends for matching only (Build also trims on write).
						continue;
					}
				}

				return { paid: true, match: op };
			}

			const last = records[records.length - 1]!;
			// Desc: last record is oldest on the page; stop if already at/before the bound.
			if (isAtOrBeforeCheckPaidSinceBound(last, sinceBound)) {
				return { paid: false };
			}
			const next = last.paging_token != null ? String(last.paging_token) : undefined;
			if (!next || next === cursor) {
				return { paid: false, searchExhausted: true };
			}
			cursor = next;
		}
		return { paid: false, searchExhausted: lastPageFull };
	}

	/**
	 * Resolve Check Paid since filters into a bound used while scanning newest-first.
	 * Since Transaction Hash is looked up on Horizon for an exclusive created_at floor.
	 */
	async resolveCheckPaidSinceBound(params: {
		receivedAfter?: string;
		sinceTransactionHash?: string;
		sinceCursor?: string;
		excludeTransactionHashes?: string[];
		excludeOperationIds?: string[];
	}): Promise<CheckPaidSinceBound> {
		const excludeHashes = new Set<string>();
		for (const raw of params.excludeTransactionHashes ?? []) {
			if (raw == null || String(raw).trim() === '') continue;
			excludeHashes.add(assertTxHash(String(raw)));
		}
		const excludeOperationIds = new Set<string>();
		for (const raw of params.excludeOperationIds ?? []) {
			if (raw == null || String(raw).trim() === '') continue;
			excludeOperationIds.add(String(raw).trim());
		}

		let afterCreatedAtMs: number | undefined;
		if (params.receivedAfter != null && String(params.receivedAfter).trim() !== '') {
			afterCreatedAtMs = parseReceivedAfterMs(String(params.receivedAfter));
		}

		let afterPagingToken: string | undefined;
		if (params.sinceCursor != null && String(params.sinceCursor).trim() !== '') {
			afterPagingToken = String(params.sinceCursor).trim();
		}

		if (params.sinceTransactionHash != null && String(params.sinceTransactionHash).trim() !== '') {
			const hash = assertTxHash(String(params.sinceTransactionHash));
			excludeHashes.add(hash);
			let tx: HorizonJson | undefined;
			let txError: unknown;
			try {
				tx = await this.getTransaction(hash);
			} catch (error) {
				txError = error;
			}
			if (txError !== undefined) {
				if (txError instanceof HorizonTransportError && txError.statusCode === 404) {
					throw new HorizonTransportError(
						'Since Transaction Hash was not found on this Horizon',
						{ kind: 'invalid_parameter', statusCode: 404, body: txError.body },
					);
				}
				if (txError instanceof HorizonTransportError) {
					throw txError;
				}
				throw new HorizonTransportError(
					networkFailureText(txError),
					{
						statusCode: extractHttpStatus(txError),
						body: extractHttpBody(txError),
						kind: 'network_error',
					},
				);
			}
			if (!tx) {
				throw new HorizonTransportError('Since Transaction Hash lookup returned no body', {
					kind: 'network_error',
				});
			}
			const txCreated = Date.parse(String(tx.created_at ?? ''));
			if (!Number.isFinite(txCreated)) {
				throw new HorizonTransportError(
					'Since Transaction Hash: Horizon transaction has no usable created_at',
					{ kind: 'invalid_parameter', body: tx },
				);
			}
			afterCreatedAtMs =
				afterCreatedAtMs == null ? txCreated : Math.max(afterCreatedAtMs, txCreated);
		}

		return {
			afterCreatedAtMs,
			afterPagingToken,
			excludeHashes,
			excludeOperationIds,
		};
	}

	/**
	 * Trigger-style poll: payments for an account since a cursor.
	 *
	 * Bootstrap (no cursor): park at the newest raw `paging_token` without replaying
	 * history. Inbound ops with `created_at` inside {@link BOOTSTRAP_CATCHUP_MS} are
	 * emitted on that first poll (oldest→newest) so a short publish→first-poll gap can
	 * deliver multiple deposits — not only the tip. Older tips are skipped (no 26h
	 * pre-publish flood). Pages desc until an op is older than the catch-up cutoff or
	 * `maxPages` is hit. When the page cap stops the walk before the catch-up cutoff,
	 * `incompleteBootstrap` is true (F21 — older in-window history may be dropped;
	 * distinct from the N6 5-minute catch-up window itself). Unfunded accounts
	 * (Horizon 404) bootstrap to cursor `"0"`. Non-Horizon JSON fails via
	 * {@link requireHorizonRecords}.
	 *
	 * `sampleOnly`: one recent inbound for Fetch Test Event; omit persisting nextCursor.
	 */
	async pollPayments(
		accountId: string,
		cursor: string | undefined,
		limit = 200,
		opts: PollPaymentsOptions = {},
	): Promise<{
		records: HorizonJson[];
		nextCursor?: string;
		bootstrapped?: boolean;
		/** True when bootstrap stopped at the page cap before the catch-up cutoff (F21). */
		incompleteBootstrap?: boolean;
	}> {
		const inboundOnly = opts.inboundOnly !== false;
		const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? limit));
		const maxPages = Math.min(50, Math.max(1, opts.maxPages ?? DEFAULT_POLL_MAX_PAGES));
		const ref = resolveAccountRef(accountId);
		const joinQs = { join: 'transactions' as const };
		// Inbound items describe only the watched account's own changes (one per change on
		// contract rows). With inboundOnly false, rows keep the legacy single record.
		const toItems = (op: HorizonJson): HorizonJson[] =>
			enrichPaymentRecords(op, inboundOnly ? ref : undefined);

		const loadPage = async (
			qs: Record<string, string | number | boolean | undefined>,
			what: string,
		): Promise<HorizonJson[] | 'missing'> => {
			let caught: unknown;
			let body: unknown;
			try {
				body = await this.getPayments(ref.horizonAccountId, { ...joinQs, ...qs });
			} catch (error) {
				caught = error;
			}
			if (caught !== undefined) {
				if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
					return 'missing';
				}
				throw caught;
			}
			return requireHorizonRecords(body, what);
		};

		if (opts.sampleOnly) {
			const records = await loadPage({ limit: pageSize, order: 'desc' }, 'pollPayments.sample');
			if (records === 'missing' || records.length === 0) {
				return { records: [], bootstrapped: true };
			}
			const inbound = inboundOnly
				? records.filter((op) => isInboundToAccount(op, ref.horizonAccountId, ref))
				: records;
			// One sample item: the first own change of the newest row that has one.
			let sample: HorizonJson | undefined;
			for (const op of inbound) {
				sample = toItems(op)[0];
				if (sample) break;
			}
			return {
				records: sample ? [sample] : [],
				bootstrapped: true,
			};
		}

		if (!cursor) {
			const catchupMs =
				opts.bootstrapCatchupMs ?? opts.bootstrapRecentMs ?? BOOTSTRAP_CATCHUP_MS;
			const cutoffMs = Date.now() - catchupMs;
			const catchupDesc: HorizonJson[] = [];
			let tipToken = '0';
			let pageCursor: string | undefined;
			let pastCutoff = false;
			let stoppedForPageCap = false;

			for (let pageNum = 0; pageNum < maxPages && !pastCutoff; pageNum++) {
				const qs: Record<string, string | number | boolean | undefined> = {
					limit: pageSize,
					order: 'desc',
				};
				if (pageCursor) qs.cursor = pageCursor;
				const records = await loadPage(qs, 'pollPayments.bootstrap');
				if (records === 'missing' || records.length === 0) {
					if (pageNum === 0) {
						return { records: [], nextCursor: '0', bootstrapped: true };
					}
					break;
				}
				if (pageNum === 0) {
					const newest = records[0]!;
					tipToken =
						newest.paging_token != null ? String(newest.paging_token) : '0';
				}
				for (const op of records) {
					const created = Date.parse(String(op.created_at ?? ''));
					if (!Number.isFinite(created) || created < cutoffMs) {
						pastCutoff = true;
						break;
					}
					if (
						!inboundOnly ||
						isInboundToAccount(op, ref.horizonAccountId, ref)
					) {
						catchupDesc.push(op);
					}
				}
				if (pastCutoff || records.length < pageSize) break;
				const last = records[records.length - 1]!;
				const next =
					last.paging_token != null ? String(last.paging_token) : undefined;
				if (!next || next === pageCursor) break;
				// Next loop iteration would exceed maxPages — page-cap incomplete (F21).
				if (pageNum + 1 >= maxPages) {
					stoppedForPageCap = true;
					break;
				}
				pageCursor = next;
			}

			// Emit oldest→newest; park exclusive asc cursor at the newest raw tip.
			const emitted = catchupDesc
				.slice()
				.reverse()
				.flatMap((op) => toItems(op));
			return {
				records: emitted,
				nextCursor: tipToken,
				bootstrapped: true,
				incompleteBootstrap: stoppedForPageCap && !pastCutoff ? true : undefined,
			};
		}

		let currentCursor = cursor;
		let nextCursor = cursor;
		const emitted: HorizonJson[] = [];
		for (let pageNum = 0; pageNum < maxPages; pageNum++) {
			const records = await loadPage(
				{ limit: pageSize, order: 'asc', cursor: currentCursor },
				'pollPayments',
			);
			if (records === 'missing' || records.length === 0) {
				break;
			}
			const lastRaw = records[records.length - 1]!;
			nextCursor =
				lastRaw.paging_token != null ? String(lastRaw.paging_token) : currentCursor;
			const pageRecords = inboundOnly
				? records.filter((op) => isInboundToAccount(op, ref.horizonAccountId, ref))
				: records;
			for (const op of pageRecords) {
				emitted.push(...toItems(op));
			}
			if (records.length < pageSize) break;
			if (nextCursor === currentCursor) break;
			currentCursor = nextCursor;
		}
		return { records: emitted, nextCursor };
	}

	/**
	 * SEP-29: before submit, if any payment-like destination publishes memo_required
	 * and the transaction has no memo, block submission.
	 */
	async assertMemoRequirements(params: {
		destinations: string[];
		hasMemo: boolean;
		skipMemoRequiredCheck?: boolean;
	}): Promise<void> {
		if (params.skipMemoRequiredCheck || params.hasMemo) return;

		for (const destination of params.destinations) {
			if (!destination) continue;
			// SEP-29 / SDK: multiplexed destinations are exempt (memo is the muxed id).
			if (destination.startsWith('M')) continue;
			let account: HorizonJson | undefined;
			let caught: unknown;
			try {
				account = await this.getAccount(destination);
			} catch (error) {
				caught = error;
			}
			if (caught !== undefined) {
				// 404: refuse — align with Build (payment destinations must exist).
				// Skipping 404 previously allowed TOCTOU: create account later with memo_required.
				if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
					throw new HorizonTransportError(
						`SEP-29: destination ${destination} does not exist on this Horizon (HTTP 404); signing/submit blocked. Payment destinations must exist (same as Build) so a later memo_required account cannot skip the memo check.`,
						{
							statusCode: 404,
							body: caught.body,
							kind: 'destination_not_found',
						},
					);
				}
				if (caught instanceof HorizonTransportError) {
					throw caught;
				}
				throw new HorizonTransportError(
					networkFailureText(caught),
					{
						statusCode: extractHttpStatus(caught),
						body: extractHttpBody(caught),
						kind: 'network_error',
					},
				);
			}
			if (!account) continue;
			const dataAttr = asRecord(account.data_attr);
			const data = asRecord(account.data);
			const flag =
				dataAttr[MEMO_REQUIRED_DATA_KEY] ?? data[MEMO_REQUIRED_DATA_KEY];
			if (flag === MEMO_REQUIRED_DATA_VALUE || flag === '1') {
				throw new MemoRequiredError(destination);
			}
		}
	}

	/**
	 * Map Horizon HTTP status + body onto the closed {@link SubmitOutcomeKind} list.
	 * Exhaustive cases: test/submitOutcomeMatrix.test.ts.
	 */
	classifySubmitResponse(statusCode: number, body: unknown): SubmitOutcome {
		const record = asRecord(body);
		const rawTitle = String(record.title ?? '');
		// The message repeats at most 200 characters of Horizon's title and 300 of its detail
		// (an answer can be megabytes long); the kind is decided from the full values.
		const title = rawTitle.slice(0, 200);
		const detail = formatDetail(record).slice(0, 300);
		const type = String(record.type ?? '');
		// Sync uses `status`; async submit uses `tx_status` (Horizon OpenAPI).
		const asyncStatus = String(record.tx_status ?? record.status ?? '');
		const txCode = transactionResultCode(body);

		let kind: SubmitOutcomeKind = 'unknown';
		let note = '';
		if (statusCode === 200) {
			// Success only for a transaction record: successful === true and a hash.
			// Any other 200 (empty, HTML, a list page, a pending status, no hash,
			// successful false) is not a Horizon answer to this submit: the payment may
			// have landed, so it stays uncertain and the hash lookup decides.
			if (isTransactionRecord(body)) kind = 'success';
			else {
				kind = 'unknown';
				note =
					'Horizon answered HTTP 200 but not with a transaction record; the payment may have landed (look up the hash)';
			}
		} else if (statusCode === 201 || asyncStatus === 'PENDING') kind = 'pending';
		else if (statusCode === 409 || asyncStatus === 'DUPLICATE') kind = 'duplicate';
		else if (statusCode === 429) kind = 'rate_limited';
		else if (statusCode === 403) kind = 'submission_disabled';
		else if (statusCode === 415) kind = 'unsupported_media_type';
		else if (statusCode === 504) kind = 'timeout';
		else if (statusCode === 503 && asyncStatus === 'TRY_AGAIN_LATER') kind = 'try_again_later';
		else if (statusCode === 503) kind = 'stale_history';
		else if (statusCode === 400) {
			if (type.includes('transaction_malformed') || rawTitle.includes('Malformed')) {
				kind = 'transaction_malformed';
			} else if (txCode === 'tx_bad_seq') {
				kind = 'tx_bad_seq';
			} else if (txCode === 'tx_too_late') {
				kind = 'tx_too_late';
			} else if (hasResultCodes(body)) {
				kind = 'transaction_failed';
			} else {
				// A 400 without Horizon result codes (a gateway page, an empty body) is not
				// Horizon's reject of this transaction: uncertain, the hash lookup decides.
				kind = 'unknown';
				note =
					'Horizon answered HTTP 400 without result codes; the payment may have landed (look up the hash)';
			}
		} else if (statusCode >= 500) kind = 'server_error';

		const base = `Horizon submit ${kind} (HTTP ${statusCode})`;
		return {
			kind,
			statusCode,
			body,
			message: note
				? `${note}${title ? `: ${title}` : ''}`
				: `${base}${title ? `: ${title}` : ''}${detail ? ` — ${detail}` : ''}`,
		};
	}

	/**
	 * POST /transactions (sync). Form-urlencoded body. Uses returnFullResponse +
	 * ignoreHttpStatusErrors so 400/504 bodies can be classified.
	 */
	async submitTransactionXdr(
		xdrBase64: string,
		opts: { timeoutMs?: number } = {},
	): Promise<SubmitOutcome> {
		let caught: unknown;
		let full:
			| {
					statusCode?: number;
					body?: unknown;
					headers?: unknown;
			  }
			| undefined;
		try {
			full = (await this.requestForm({
				path: 'transactions',
				xdrBase64,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				timeout: opts.timeoutMs,
			})) as {
				statusCode?: number;
				body?: unknown;
				headers?: unknown;
			};
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError && caught.kind === 'network_error') {
				return {
					kind: 'network_error',
					message: caught.message,
					body: caught.body,
					statusCode: caught.statusCode,
				};
			}
			if (caught instanceof HorizonTransportError) {
				throw caught;
			}
			throw new HorizonTransportError(
				networkFailureText(caught),
				{
					statusCode: extractHttpStatus(caught),
					body: extractHttpBody(caught),
					kind: 'network_error',
				},
			);
		}
		const statusCode = full?.statusCode ?? 0;
		const outcome = this.classifySubmitResponse(statusCode, full?.body);
		outcome.headers = headerMap(full?.headers);
		return outcome;
	}

	/**
	 * POST /transactions_async when callers need the async outcome matrix.
	 */
	async submitTransactionXdrAsync(
		xdrBase64: string,
		opts: { timeoutMs?: number } = {},
	): Promise<SubmitOutcome> {
		let caught: unknown;
		let full:
			| {
					statusCode?: number;
					body?: unknown;
					headers?: unknown;
			  }
			| undefined;
		try {
			full = (await this.requestForm({
				path: 'transactions_async',
				xdrBase64,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				timeout: opts.timeoutMs,
			})) as {
				statusCode?: number;
				body?: unknown;
				headers?: unknown;
			};
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError && caught.kind === 'network_error') {
				return {
					kind: 'network_error',
					message: caught.message,
					body: caught.body,
					statusCode: caught.statusCode,
				};
			}
			if (caught instanceof HorizonTransportError) {
				throw caught;
			}
			throw new HorizonTransportError(
				networkFailureText(caught),
				{
					statusCode: extractHttpStatus(caught),
					body: extractHttpBody(caught),
					kind: 'network_error',
				},
			);
		}
		const statusCode = full?.statusCode ?? 0;
		const outcome = this.classifySubmitResponse(statusCode, full?.body);
		outcome.headers = headerMap(full?.headers);
		return outcome;
	}

	/**
	 * Lookup by hash. 404 means not yet ingested / not found — not proof of failure.
	 * HTTP 200 bodies whose identity does not intersect `allowedHashes` (default: the
	 * requested hash) are treated as not found for settlement (F07). Fee-bump
	 * resources may identify via top-level, inner, or fee_bump_transaction hashes.
	 */
	async lookupByHash(
		hash: string,
		opts?: { allowedHashes?: readonly string[] },
	): Promise<LookupByHashResult> {
		let caught: unknown;
		let full: { statusCode?: number; body?: unknown } | undefined;
		try {
			full = (await this.request({
				path: `transactions/${encodeURIComponent(hash)}`,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
			})) as { statusCode?: number; body?: unknown };
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			if (caught instanceof HorizonTransportError) {
				return { found: false, statusCode: caught.statusCode };
			}
			return { found: false, statusCode: extractHttpStatus(caught) };
		}

		const statusCode = full?.statusCode ?? 0;
		if (statusCode === 404) {
			return { found: false, statusCode };
		}
		if (statusCode >= 200 && statusCode < 300) {
			const transaction = asRecord(full?.body);
			const allowed =
				opts?.allowedHashes != null && opts.allowedHashes.length > 0
					? opts.allowedHashes
					: [hash];
			// Foreign / missing / ambiguous identity must never count as found (F07).
			if (!lookupResponseMatchesIdentity(transaction, allowed)) {
				return { found: false, statusCode };
			}
			return {
				found: true,
				statusCode,
				transaction,
				successful: transaction.successful === true,
			};
		}
		return { found: false, statusCode };
	}

	/**
	 * After an uncertain submit: sleep + hash lookup.
	 * Uses n8n-workflow sleep, not the restricted timer global.
	 */
	async lookupByHashWithRetry(
		hash: string,
		opts?: { allowedHashes?: readonly string[] },
	): Promise<LookupByHashResult> {
		let last: LookupByHashResult = { found: false };
		for (let i = 0; i < this.lookupAttempts; i++) {
			if (i > 0) {
				await sleep(this.lookupDelayMs);
			}
			last = await this.lookupByHash(hash, opts);
			if (last.found) return last;
		}
		return last;
	}

	/**
	 * GET / — compare Horizon `network_passphrase` to the credential value.
	 * Prevents hashing/looking up with the wrong network while still posting the XDR.
	 */
	async assertNetworkPassphrase(expected: string): Promise<void> {
		const want = expected.trim();
		if (!want) {
			throw new HorizonTransportError('Network passphrase is required', {
				kind: 'network_mismatch',
			});
		}
		const root = asRecord(await this.request({ path: '' }));
		const got =
			root.network_passphrase != null ? String(root.network_passphrase).trim() : '';
		if (!got) {
			throw new HorizonTransportError(
				'Horizon root did not return network_passphrase; refusing Sign/Submit',
				{ kind: 'network_mismatch', body: root },
			);
		}
		if (got !== want) {
			// Do not echo credential or Horizon passphrase values (credential may hold a seed by mistake).
			throw new HorizonTransportError(
				'Horizon network_passphrase does not match the credential Network Passphrase (check Horizon URL and network)',
				{ kind: 'network_mismatch' },
			);
		}
	}

	/**
	 * Submit then, when the outcome is uncertain, resolve via hash lookup + sleep.
	 * Fee-bump: lookup uses the inner hash (Horizon guide); optional expectedHash may be
	 * either the envelope hash or the inner/lookup hash.
	 * Asserts Horizon root network_passphrase matches the credential before submit.
	 */
	async submitAndResolve(
		xdrBase64: string,
		opts: {
			networkPassphrase: string;
			expectedHash?: string;
			skipMemoRequiredCheck?: boolean;
			skipNetworkPassphraseCheck?: boolean;
			timeoutMs?: number;
			/**
			 * After a definitive reject (`transaction_failed`, `transaction_malformed`),
			 * run one lookup by hash with the identity check, and report whether the
			 * transaction is on the ledger as failed (`failedOnLedger`, its sequence
			 * number was used) or not there (`notOnLedger`). Off by default.
			 */
			lookupAfterReject?: boolean;
		},
	): Promise<SubmitAndResolveResult> {
		if (!opts.skipNetworkPassphraseCheck) {
			await this.assertNetworkPassphrase(opts.networkPassphrase);
		}

		const { envelopeHash, lookupHash } = hashesFromXdr(xdrBase64, opts.networkPassphrase);
		// Before any lookup or POST: an envelope signed for another network is refused here.
		assertSignedForNetwork(xdrBase64, opts.networkPassphrase);
		if (opts.expectedHash != null && opts.expectedHash.trim() !== '') {
			const expected = normalizeTxHash(opts.expectedHash);
			if (
				expected !== normalizeTxHash(lookupHash) &&
				expected !== normalizeTxHash(envelopeHash)
			) {
				throw new HorizonTransportError(
					`Transaction hash does not match XDR (the entered hash is not repeated; lookup ${normalizeTxHash(lookupHash)}, envelope ${normalizeTxHash(envelopeHash)})`,
					{ kind: 'hash_mismatch' },
				);
			}
		}

		if (!opts.skipMemoRequiredCheck) {
			const fromXdr = extractMemoCheckFromXdr(xdrBase64, opts.networkPassphrase);
			await this.assertMemoRequirements({
				destinations: fromXdr.destinations,
				hasMemo: fromXdr.hasMemo,
				skipMemoRequiredCheck: false,
			});
		}

		// Intended identity for preflight + recovery settlement (fee-bump: inner and/or outer).
		const allowedHashes = [lookupHash, envelopeHash];

		// Fail-closed idempotency (finding 26): if this hash is already successful on
		// ledger, do not POST again and do not report a fresh settled payment.
		// Foreign successful bodies must not authorize alreadyOnLedger (F07).
		const prior = await this.lookupByHash(lookupHash, { allowedHashes });
		if (
			prior.found &&
			prior.successful === true &&
			lookupResponseMatchesIdentity(prior.transaction, allowedHashes)
		) {
			return {
				submit: {
					kind: 'duplicate',
					message: `Hash ${normalizeTxHash(lookupHash)} is already on ledger (duplicate submit; not a new payment)`,
					statusCode: prior.statusCode,
					body: prior.transaction,
				},
				lookup: prior,
				derivedHash: lookupHash,
				envelopeHash,
				settled: false,
				alreadyOnLedger: true,
			};
		}

		let submit = await this.submitTransactionXdr(xdrBase64, {
			timeoutMs: opts.timeoutMs,
		});

		if (submit.kind === 'success') {
			// The POST was sent, so a success answer whose hash is missing or another
			// transaction's is uncertain, never an error with no lookup: the payment may
			// have landed. The identity-checked lookup below decides.
			submit = successHashCheck(submit, lookupHash, envelopeHash);
		}

		if (!UNCERTAIN_SUBMIT_KINDS.includes(submit.kind)) {
			const definitiveReject =
				submit.kind === 'transaction_failed' || submit.kind === 'transaction_malformed';
			if (opts.lookupAfterReject && definitiveReject) {
				return await this.resolveAfterReject(submit, lookupHash, envelopeHash, allowedHashes);
			}
			return {
				submit,
				derivedHash: lookupHash,
				envelopeHash,
				settled: submit.kind === 'success',
			};
		}

		const lookup = await this.lookupByHashWithRetry(lookupHash, { allowedHashes });
		// Identity-gated settlement only (F07 / flow-probes delayedMismatchedLookup).
		const identityOk =
			lookup.found === true &&
			lookupResponseMatchesIdentity(lookup.transaction, allowedHashes);
		const ledgerSuccess = identityOk && lookup.successful === true;
		// 409/DUPLICATE that resolves to a successful ledger entry is not a new payment.
		const alreadyOnLedger = submit.kind === 'duplicate' && ledgerSuccess;
		return {
			submit,
			lookup,
			derivedHash: lookupHash,
			envelopeHash,
			settled: alreadyOnLedger ? false : ledgerSuccess,
			alreadyOnLedger: alreadyOnLedger || undefined,
			failedOnLedger: identityOk && isFailedRecord(lookup.transaction) ? true : undefined,
		};
	}

	/**
	 * One lookup by hash after a definitive reject (see `lookupAfterReject`).
	 * Found and failed: the sequence number was used. Found and successful should
	 * not happen after a reject; it is returned as uncertain, never as nothing paid.
	 */
	private async resolveAfterReject(
		submit: SubmitOutcome,
		lookupHash: string,
		envelopeHash: string,
		allowedHashes: readonly string[],
	): Promise<SubmitAndResolveResult> {
		const lookup = await this.lookupByHash(lookupHash, { allowedHashes });
		const identityOk =
			lookup.found === true &&
			lookupResponseMatchesIdentity(lookup.transaction, allowedHashes);
		const base = { lookup, derivedHash: lookupHash, envelopeHash, settled: false };
		if (identityOk && isFailedRecord(lookup.transaction)) {
			return { ...base, submit, failedOnLedger: true };
		}
		if (identityOk && lookup.successful === true) {
			return {
				...base,
				submit: {
					...submit,
					kind: 'unknown',
					message: `Horizon rejected the submit (${submit.kind}), but the ledger lookup found hash ${normalizeTxHash(lookupHash)} as successful`,
				},
			};
		}
		return { ...base, submit, notOnLedger: true };
	}
}
