import { sleep } from 'n8n-workflow';

import { MuxedAccount, StrKey, TransactionBuilder } from '../bundled/stellarBase';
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
 * Parse a Stellar amount string to stroops (BigInt), 7 fractional digits.
 * Rejects non-numeric input, negatives, and more than 7 decimal places.
 */
export function amountToStroops(amount: string): bigint {
	const trimmed = amount.trim();
	if (!/^\d+(\.\d+)?$/.test(trimmed)) {
		throw new HorizonTransportError(`Invalid amount: ${amount}`, { kind: 'invalid_amount' });
	}
	const [wholeRaw, fracRaw = ''] = trimmed.split('.');
	if (fracRaw.length > 7) {
		throw new HorizonTransportError(`Amount has more than 7 decimal places: ${amount}`, {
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
 */
export function resolveAccountRef(accountId: string): AccountRef {
	const id = accountId.trim();
	if (!id) {
		throw new HorizonTransportError('Account ID is required', { kind: 'invalid_account' });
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
			throw new HorizonTransportError(`Invalid muxed account ID: ${accountId}`, {
				kind: 'invalid_account',
			});
		}
		return {
			horizonAccountId: mux.baseAccount().accountId(),
			muxedAddress: mux.accountId(),
			muxedId: String(mux.id()),
		};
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
	return false;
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
		throw new HorizonTransportError(`Invalid transaction hash: ${hash}`, {
			kind: 'invalid_hash',
		});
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
		if (
			type === 'payment' ||
			type === 'pathPaymentStrictSend' ||
			type === 'pathPaymentStrictReceive' ||
			type === 'accountMerge' ||
			type === 'createAccount'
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

/** Network hash of the outer envelope (hex). Prefer {@link hashesFromXdr} for fee-bumps. */
export function hashFromXdr(xdrBase64: string, networkPassphrase: string): string {
	return hashesFromXdr(xdrBase64, networkPassphrase).envelopeHash;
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
 * Muxed Account IDs: Horizon changes only expose G addresses — skip invoke matching
 * when the query is muxed (would otherwise mark every muxed customer paid).
 * Same-op clawback of the same asset/amount cancels the transfer.
 */
export function matchInvokeHostTransfer(
	op: HorizonJson,
	ref: AccountRef,
	wantStroops: bigint,
	nativeWanted: boolean,
	wantCode: string,
	wantIssuer: string,
): boolean {
	// Horizon asset_balance_changes.to is a G account; cannot attribute to one muxed id.
	if (ref.muxedAddress) return false;

	const changes = op.asset_balance_changes;
	if (!Array.isArray(changes)) return false;

	let inbound = 0n;
	let clawed = 0n;
	for (const raw of changes) {
		const ch = asRecord(raw);
		const chType = String(ch.type ?? '');
		if (!assetChangeMatches(ch, nativeWanted, wantCode, wantIssuer)) continue;
		let gotStroops: bigint;
		try {
			gotStroops = amountToStroops(String(ch.amount ?? ''));
		} catch {
			continue;
		}
		if (chType === 'transfer' || chType === 'mint') {
			const to = String(ch.to ?? '');
			if (to === ref.horizonAccountId) inbound += gotStroops;
		} else if (chType === 'clawback' || chType === 'burn') {
			const from = String(ch.from ?? ch.to ?? '');
			if (from === ref.horizonAccountId) clawed += gotStroops;
		}
	}
	return inbound - clawed === wantStroops && wantStroops > 0n;
}

/**
 * Horizon client replacement: all network I/O goes through n8n's httpRequest.
 * It does not use the SDK's Horizon client or timer globals; delays use n8n's sleep.
 */
export class HorizonTransport {
	private readonly httpRequest: HttpRequestFn;
	private readonly horizonUrl: string;
	private readonly lookupDelayMs: number;
	private readonly lookupAttempts: number;

	constructor(opts: HorizonTransportOptions) {
		this.httpRequest = opts.httpRequest;
		this.horizonUrl = opts.horizonUrl;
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
				timeout: options.timeout,
			});
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			const err = caught as { message?: string };
			throw new HorizonTransportError(err.message ?? 'Horizon request failed', {
				statusCode: extractHttpStatus(caught),
				body: extractHttpBody(caught),
				kind: 'network_error',
			});
		}
		throw new HorizonTransportError('Horizon request failed', { kind: 'network_error' });
	}

	/**
	 * Horizon submit body: application/x-www-form-urlencoded `tx=<xdr>`
	 * (SDK 17.1.0 server.js). JSON bodies get HTTP 415.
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
				timeout: options.timeout,
			});
		} catch (error) {
			caught = error;
		}
		if (caught !== undefined) {
			const err = caught as { message?: string };
			throw new HorizonTransportError(err.message ?? 'Horizon submit failed', {
				statusCode: extractHttpStatus(caught),
				body: extractHttpBody(caught),
				kind: 'network_error',
			});
		}
		throw new HorizonTransportError('Horizon submit failed', { kind: 'network_error' });
	}

	/** GET /accounts/{id} (muxed M… decoded to underlying G). */
	async getAccount(accountId: string): Promise<HorizonJson> {
		const ref = resolveAccountRef(accountId);
		const body = await this.request({
			path: `accounts/${encodeURIComponent(ref.horizonAccountId)}`,
		});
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
		return asRecord(body);
	}

	/** GET /transactions/{hash} (normalized lowercase hex, no 0x). */
	async getTransaction(hash: string): Promise<HorizonJson> {
		const normalized = assertTxHash(hash);
		const body = await this.request({
			path: `transactions/${encodeURIComponent(normalized)}`,
		});
		return asRecord(body);
	}

	/** GET /fee_stats */
	async getFeeStats(): Promise<HorizonJson> {
		const body = await this.request({ path: 'fee_stats' });
		return asRecord(body);
	}

	/**
	 * Suggested inclusive fee (stroops) from fee_stats, floored at 100 / operation.
	 * Transport helper for later build/sign cuts; not yet exposed as a Stellar node operation.
	 */
	async suggestFee(operations = 1): Promise<string> {
		const stats = await this.getFeeStats();
		const last = stats.last_ledger_base_fee;
		const base =
			typeof last === 'number' ? last : typeof last === 'string' ? Number(last) : 100;
		const perOp = Number.isFinite(base) ? Math.max(100, Math.floor(base)) : 100;
		return String(perOp * Math.max(1, operations));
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
		let cursor: string | undefined;
		let lastPageFull = false;

		for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
			const qs: Record<string, string | number | boolean | undefined> = {
				limit: pageSize,
				order: 'desc',
				join: 'transactions',
			};
			if (cursor) qs.cursor = cursor;
			const page = await this.getPayments(ref.horizonAccountId, qs);
			const records = (page._embedded as HorizonJson | undefined)?.records;
			if (!Array.isArray(records) || records.length === 0) {
				return { paid: false };
			}
			lastPageFull = records.length >= pageSize;

			for (const raw of records) {
				const op = asRecord(raw);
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
					let memo = tx.memo != null ? String(tx.memo) : '';
					if (memoTypeWanted === 'hash' || memoTypeWanted === 'return') {
						memo = memo.toLowerCase();
						if (memo !== memoWanted.toLowerCase()) continue;
					} else if (memoTypeWanted === 'id') {
						try {
							if (BigInt(memo) !== BigInt(memoWanted)) continue;
						} catch {
							continue;
						}
					} else if (memo !== memoWanted) {
						continue;
					}
				}

				return { paid: true, match: op };
			}

			const last = asRecord(records[records.length - 1]);
			const next = last.paging_token != null ? String(last.paging_token) : undefined;
			if (!next || next === cursor) {
				return { paid: false, searchExhausted: true };
			}
			cursor = next;
		}
		return { paid: false, searchExhausted: lastPageFull };
	}

	/**
	 * Trigger-style poll: payments for an account since a cursor.
	 * With no cursor, bootstrap to the latest paging token (or "0" if the account
	 * has no payments yet) and emit no historical records.
	 */
	async pollPayments(
		accountId: string,
		cursor: string | undefined,
		limit = 10,
		opts: { inboundOnly?: boolean } = {},
	): Promise<{ records: HorizonJson[]; nextCursor?: string; bootstrapped?: boolean }> {
		const inboundOnly = opts.inboundOnly !== false;
		const ref = resolveAccountRef(accountId);
		if (!cursor) {
			const page = await this.getPayments(ref.horizonAccountId, {
				limit: 1,
				order: 'desc',
			});
			const recordsRaw = (page._embedded as HorizonJson | undefined)?.records;
			const records = Array.isArray(recordsRaw)
				? recordsRaw.map((r) => asRecord(r))
				: [];
			const first = records[0];
			// Empty account: cursor "0" so the next poll emits the first real payments.
			const nextCursor =
				first?.paging_token != null ? String(first.paging_token) : '0';
			return { records: [], nextCursor, bootstrapped: true };
		}

		const qs: Record<string, string | number | boolean | undefined> = {
			limit,
			order: 'asc',
			cursor,
		};
		const page = await this.getPayments(ref.horizonAccountId, qs);
		const recordsRaw = (page._embedded as HorizonJson | undefined)?.records;
		let records = Array.isArray(recordsRaw)
			? recordsRaw.map((r) => asRecord(r))
			: [];
		// Advance cursor from the full page (before inbound filter) so we do not stall.
		const lastRaw = records[records.length - 1];
		const nextCursor =
			lastRaw?.paging_token != null ? String(lastRaw.paging_token) : cursor;
		if (inboundOnly) {
			records = records.filter((op) => isInboundToAccount(op, ref.horizonAccountId, ref));
		}
		return { records, nextCursor };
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
				// 404: account absent on this Horizon ⇒ treat as not memo_required.
				// TOCTOU residual: the account may be created later with memo_required.
				if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
					continue;
				}
				if (caught instanceof HorizonTransportError) {
					throw caught;
				}
				throw new HorizonTransportError(
					caught instanceof Error ? caught.message : 'SEP-29 account lookup failed',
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
		const title = String(record.title ?? '');
		const detail = formatDetail(record);
		const type = String(record.type ?? '');
		// Sync uses `status`; async submit uses `tx_status` (Horizon OpenAPI).
		const asyncStatus = String(record.tx_status ?? record.status ?? '');
		const txCode = transactionResultCode(body);

		let kind: SubmitOutcomeKind = 'unknown';
		if (statusCode === 200) {
			// Horizon success bodies set successful:true; treat explicit false as failed.
			if (record.successful === false) kind = 'transaction_failed';
			else kind = 'success';
		} else if (statusCode === 201 || asyncStatus === 'PENDING') kind = 'pending';
		else if (statusCode === 409 || asyncStatus === 'DUPLICATE') kind = 'duplicate';
		else if (statusCode === 429) kind = 'rate_limited';
		else if (statusCode === 403) kind = 'submission_disabled';
		else if (statusCode === 415) kind = 'unsupported_media_type';
		else if (statusCode === 504) kind = 'timeout';
		else if (statusCode === 503 && asyncStatus === 'TRY_AGAIN_LATER') kind = 'try_again_later';
		else if (statusCode === 503) kind = 'stale_history';
		else if (statusCode === 400) {
			if (type.includes('transaction_malformed') || title.includes('Malformed')) {
				kind = 'transaction_malformed';
			} else if (txCode === 'tx_bad_seq') {
				kind = 'tx_bad_seq';
			} else if (txCode === 'tx_too_late') {
				kind = 'tx_too_late';
			} else if (asyncStatus === 'ERROR') {
				kind = 'transaction_failed';
			} else {
				kind = 'transaction_failed';
			}
		} else if (statusCode >= 500) kind = 'server_error';

		return {
			kind,
			statusCode,
			body,
			message: `Horizon submit ${kind} (HTTP ${statusCode})${title ? `: ${title}` : ''}${detail ? ` — ${detail}` : ''}`,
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
				caught instanceof Error ? caught.message : 'Horizon submit failed',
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
				caught instanceof Error ? caught.message : 'Horizon async submit failed',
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
	 */
	async lookupByHash(hash: string): Promise<LookupByHashResult> {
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
	async lookupByHashWithRetry(hash: string): Promise<LookupByHashResult> {
		let last: LookupByHashResult = { found: false };
		for (let i = 0; i < this.lookupAttempts; i++) {
			if (i > 0) {
				await sleep(this.lookupDelayMs);
			}
			last = await this.lookupByHash(hash);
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
			throw new HorizonTransportError(
				`Horizon network_passphrase (${got}) does not match credential (${want})`,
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
		},
	): Promise<{
		submit: SubmitOutcome;
		lookup?: LookupByHashResult;
		derivedHash: string;
		envelopeHash: string;
		settled?: boolean;
	}> {
		if (!opts.skipNetworkPassphraseCheck) {
			await this.assertNetworkPassphrase(opts.networkPassphrase);
		}

		const { envelopeHash, lookupHash } = hashesFromXdr(xdrBase64, opts.networkPassphrase);
		if (opts.expectedHash != null && opts.expectedHash.trim() !== '') {
			const expected = normalizeTxHash(opts.expectedHash);
			if (
				expected !== normalizeTxHash(lookupHash) &&
				expected !== normalizeTxHash(envelopeHash)
			) {
				throw new HorizonTransportError(
					`Transaction hash does not match XDR (expected ${expected}, lookup ${normalizeTxHash(lookupHash)}, envelope ${normalizeTxHash(envelopeHash)})`,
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

		const submit = await this.submitTransactionXdr(xdrBase64, {
			timeoutMs: opts.timeoutMs,
		});

		if (!UNCERTAIN_SUBMIT_KINDS.includes(submit.kind)) {
			if (submit.kind === 'success') {
				const body = asRecord(submit.body);
				const bodyHash =
					body.hash != null ? normalizeTxHash(String(body.hash)) : '';
				if (
					bodyHash &&
					bodyHash !== normalizeTxHash(lookupHash) &&
					bodyHash !== normalizeTxHash(envelopeHash)
				) {
					throw new HorizonTransportError(
						`Horizon success hash (${bodyHash}) does not match XDR lookup (${normalizeTxHash(lookupHash)}) or envelope (${normalizeTxHash(envelopeHash)}); check network passphrase`,
						{ kind: 'hash_mismatch', body: submit.body },
					);
				}
			}
			return {
				submit,
				derivedHash: lookupHash,
				envelopeHash,
				settled: submit.kind === 'success',
			};
		}

		const lookup = await this.lookupByHashWithRetry(lookupHash);
		return {
			submit,
			lookup,
			derivedHash: lookupHash,
			envelopeHash,
			settled: lookup.found ? lookup.successful === true : false,
		};
	}
}
