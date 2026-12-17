import {
	Account,
	Asset,
	Memo,
	Operation,
	StrKey,
	TransactionBuilder,
	type StellarAccount,
	type StellarAsset,
} from '../bundled/stellarBase';
import {
	buildMinTimeSpreadSeconds,
	buildUniquenessSaltSeconds,
	SIGNER_MAX_WINDOW_SECONDS,
} from './batchTiming';
import {
	DEFAULT_WALLET_MAX_FEE_STROOPS,
	MIN_FEE_STROOPS,
} from './feeDefaults';
import { amountToStroops, HorizonTransport } from './horizonTransport';
import { MIN_TIME_SLACK_SECONDS } from './minTimeSlack';
import { HorizonTransportError, type HorizonJson } from './types';

/** SEP-29 value "1" as Horizon base64. */
const MEMO_REQUIRED_DATA_VALUE = 'MQ==';
const MEMO_REQUIRED_DATA_KEY = 'config.memo_required';
const MEMO_TEXT_MAX_BYTES = 28;

export interface BuildPaymentParams {
	sourceAccount: string;
	destination: string;
	/** Decimal amount; callers should coerce numbers to string before build. */
	amount: string;
	assetCode?: string;
	assetIssuer?: string;
	/** Optional text memo (UTF-8, max 28 bytes). Numbers are coerced to text. */
	memo?: string | number;
	/** Seconds the network accepts the tx after build (default 300). */
	timeLimitSeconds?: number;
	networkPassphrase: string;
	/**
	 * Inclusive fee in stroops. When blank/omitted, Build uses suggestFee capped at
	 * {@link maxFee} (default {@link DEFAULT_WALLET_MAX_FEE_STROOPS}).
	 */
	fee?: string;
	/**
	 * Cap for empty-Fee suggestFee (stroops). Defaults to the Wallet Maximum Fee
	 * default so default Build→Sign works without raising the policy ceiling.
	 */
	maxFee?: number;
}

export interface BuildPaymentResult {
	transactionXdr: string;
	hash: string;
	source: string;
	destination: string;
	amount: string;
	asset: string;
	fee: string;
	sequence: string;
	memo: string | null;
	memoRequired: boolean;
}

/** Cached source Account objects so multi-item runs advance sequence in order. */
export type SourceAccountCache = Map<string, StellarAccount>;

/**
 * What one Build run reads from Horizon once instead of once per item. Create one
 * per execution ({@link createBuildRequestCache}); never keep it across executions.
 *
 * - `networkCheckedFor`: the passphrase whose network check already passed in this
 *   run. Build skips its own check only for that same passphrase.
 * - `destinations`: destination account records that were found. A missing
 *   destination is not kept, so the next item to it asks again. The memo-required
 *   and trustline checks still run per item on the kept record.
 * - `fees`: the suggested fee per cap, so every item of one run uses one fee read.
 */
export type BuildRequestCache = {
	networkCheckedFor?: string;
	destinations: Map<string, HorizonJson>;
	fees: Map<number, string>;
};

export function createBuildRequestCache(): BuildRequestCache {
	return { destinations: new Map(), fees: new Map() };
}

function asRecord(value: unknown): HorizonJson {
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as HorizonJson;
	}
	return {};
}

function isNativeAssetCode(code: string): boolean {
	const c = code.trim().toUpperCase();
	return c === 'XLM' || c === 'NATIVE';
}

function parseAsset(
	assetCode: string | undefined,
	assetIssuer: string | undefined,
): { asset: StellarAsset; name: string } {
	// Blank/missing code is refused (UI default is already "XLM"). Empty expression
	// results must not silently pay native XLM.
	const code = (assetCode ?? '').trim();
	if (!code) {
		throw new HorizonTransportError(
			'Asset Code is empty; use XLM for lumens or set the credit asset code',
			{ kind: 'invalid_asset' },
		);
	}
	const issuer = (assetIssuer ?? '').trim();
	if (isNativeAssetCode(code)) {
		if (issuer) {
			throw new HorizonTransportError(
				'Asset Issuer must be empty when Asset Code is XLM/native',
				{ kind: 'invalid_asset' },
			);
		}
		return { asset: Asset.native(), name: 'XLM' };
	}
	if (!issuer) {
		throw new HorizonTransportError(
			'Asset Issuer is required when Asset Code is not XLM/native',
			{ kind: 'invalid_asset' },
		);
	}
	if (!StrKey.isValidEd25519PublicKey(issuer)) {
		throw new HorizonTransportError(
			"Invalid asset issuer: use the issuer's G-address (the value is not repeated)",
			{ kind: 'invalid_asset' },
		);
	}
	let asset: StellarAsset | undefined;
	try {
		asset = new Asset(code, issuer);
	} catch {
		// The SDK text is not passed on: the refusal below names the fields, not their values.
		asset = undefined;
	}
	if (asset !== undefined) {
		return { asset, name: `${asset.getCode()}:${asset.getIssuer()}` };
	}
	throw new HorizonTransportError(
		'Invalid asset: check Asset Code (1-12 letters or digits) and Asset Issuer (the values are not repeated)',
		{ kind: 'invalid_asset' },
	);
}

function requireGAccount(value: string, field: string): string {
	const id = value.trim();
	if (!id || !StrKey.isValidEd25519PublicKey(id)) {
		throw new HorizonTransportError(
			`${field} must be a valid G-address (muxed M-addresses are out of scope for Build)`,
			{ kind: field === 'Destination' ? 'invalid_destination' : 'invalid_account' },
		);
	}
	return id;
}

function readTextMemo(value: string | number | undefined | null): string | undefined {
	if (value == null) return undefined;
	let memo: string;
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new HorizonTransportError('Memo must be a finite number or text', {
				kind: 'invalid_memo',
			});
		}
		memo = Number.isInteger(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
			? String(value)
			: value.toFixed(7).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
	} else {
		memo = String(value);
	}
	// Trim ends so Build and Check Paid agree (Check Paid text match also trims).
	memo = memo.trim();
	if (memo === '') return undefined;
	if (Buffer.byteLength(memo, 'utf8') > MEMO_TEXT_MAX_BYTES) {
		throw new HorizonTransportError(
			`Memo is longer than ${MEMO_TEXT_MAX_BYTES} bytes (UTF-8)`,
			{ kind: 'invalid_memo' },
		);
	}
	return memo;
}

function normalizePaymentAmount(amount: string): string {
	const stroops = amountToStroops(amount);
	if (stroops <= 0n) {
		throw new HorizonTransportError('Amount must be greater than zero', {
			kind: 'invalid_amount',
		});
	}
	const whole = stroops / 10_000_000n;
	const frac = (stroops % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
	return frac.length > 0 ? `${whole.toString()}.${frac}` : whole.toString();
}

/**
 * Resolve inclusive Build fee: blank → capped suggestFee; set → whole stroops ≥ 100.
 */
async function resolveBuildFee(
	transport: HorizonTransport,
	feeRaw: string | undefined,
	maxFeeCap: number | undefined,
	requestCache?: BuildRequestCache,
): Promise<string> {
	const trimmed = feeRaw?.trim() ?? '';
	if (trimmed === '') {
		const cap =
			maxFeeCap !== undefined && Number.isFinite(maxFeeCap) && maxFeeCap > 0
				? Math.floor(maxFeeCap)
				: DEFAULT_WALLET_MAX_FEE_STROOPS;
		const known = requestCache?.fees.get(cap);
		if (known !== undefined) return known;
		const suggested = await transport.suggestFee(1, { maxFee: cap });
		requestCache?.fees.set(cap, suggested);
		return suggested;
	}
	if (!/^\d+$/.test(trimmed)) {
		throw new HorizonTransportError(
			'Fee (Stroops) must be a whole number of stroops (for example 100). Non-numeric values are not accepted.',
			{ kind: 'invalid_fee' },
		);
	}
	const n = Number(trimmed);
	if (!Number.isSafeInteger(n)) {
		throw new HorizonTransportError(
			'Fee (Stroops) is too large to use safely. Enter a whole number of stroops.',
			{ kind: 'invalid_fee' },
		);
	}
	if (n < MIN_FEE_STROOPS) {
		throw new HorizonTransportError(
			`Fee (Stroops) must be at least ${MIN_FEE_STROOPS} (Stellar network minimum). Got ${n}.`,
			{ kind: 'invalid_fee' },
		);
	}
	return String(n);
}

function accountRequiresMemo(account: HorizonJson): boolean {
	const dataAttr = asRecord(account.data_attr);
	const data = asRecord(account.data);
	const flag = dataAttr[MEMO_REQUIRED_DATA_KEY] ?? data[MEMO_REQUIRED_DATA_KEY];
	return flag === MEMO_REQUIRED_DATA_VALUE || flag === '1';
}

function destinationCanReceive(
	account: HorizonJson,
	receiverId: string,
	asset: StellarAsset,
	assetName: string,
): boolean {
	if (asset.isNative() || assetName === 'XLM') return true;
	if (asset.getIssuer() === receiverId) return true;
	const balances = account.balances;
	if (!Array.isArray(balances)) return false;
	for (const raw of balances) {
		const line = asRecord(raw);
		if (line.asset_type === 'native') continue;
		const code = line.asset_code != null ? String(line.asset_code) : '';
		const lineIssuer = line.asset_issuer != null ? String(line.asset_issuer).trim() : '';
		if (`${code}:${lineIssuer}` === assetName) return true;
	}
	return false;
}

async function loadAccountOrThrow(
	transport: HorizonTransport,
	accountId: string,
	missingKind: 'account_not_found' | 'destination_not_found',
	missingMessage: string,
): Promise<HorizonJson> {
	let account: HorizonJson | undefined;
	let caught: unknown;
	try {
		account = await transport.getAccount(accountId);
	} catch (error) {
		caught = error;
	}
	if (account !== undefined) {
		return account;
	}
	if (caught instanceof HorizonTransportError && caught.statusCode === 404) {
		throw new HorizonTransportError(missingMessage, {
			kind: missingKind,
			statusCode: 404,
			body: caught.body,
		});
	}
	if (caught instanceof HorizonTransportError) {
		throw caught;
	}
	throw new HorizonTransportError(
		caught instanceof Error ? caught.message : 'Horizon request failed',
		{ kind: 'network_error' },
	);
}

/**
 * Build one unsigned payment (native XLM or issued asset) via HorizonTransport + bundled /base.
 * Does not sign. Destination muxed addresses are refused (out of Shine-Build scope).
 */
export async function buildPayment(
	transport: HorizonTransport,
	params: BuildPaymentParams,
	sourceCache?: SourceAccountCache,
	requestCache?: BuildRequestCache,
): Promise<BuildPaymentResult> {
	const sourceAccount = requireGAccount(params.sourceAccount, 'Source Account');
	const destination = requireGAccount(params.destination, 'Destination');
	const amount = normalizePaymentAmount(params.amount);
	const { asset, name: assetName } = parseAsset(params.assetCode, params.assetIssuer);
	const memo = readTextMemo(params.memo);
	const timeLimit = params.timeLimitSeconds ?? 300;
	if (!Number.isFinite(timeLimit) || !Number.isInteger(timeLimit) || timeLimit < 1) {
		throw new HorizonTransportError(
			'Time Limit (Seconds) must be a whole number of seconds, 1 or more',
			{ kind: 'invalid_time_bounds' },
		);
	}
	if (timeLimit > SIGNER_MAX_WINDOW_SECONDS) {
		// Sign refuses maxTime more than 3600 s ahead; above that, whether Sign accepts
		// would depend on the second it runs in. Refuse here so the answer is fixed.
		throw new HorizonTransportError(
			`Time Limit (Seconds) must be at most ${SIGNER_MAX_WINDOW_SECONDS}: the Stellar Signer refuses a longer time window. Nothing was built.`,
			{ kind: 'invalid_time_bounds' },
		);
	}
	const passphrase = params.networkPassphrase.trim();
	if (!passphrase) {
		throw new HorizonTransportError('Network passphrase is required', {
			kind: 'network_mismatch',
		});
	}

	// Same pin as Sign/Submit: refuse when Horizon root ≠ credential passphrase.
	// Skipped only when this run already pinned the same passphrase.
	if (requestCache?.networkCheckedFor !== passphrase) {
		await transport.assertNetworkPassphrase(passphrase);
		if (requestCache) requestCache.networkCheckedFor = passphrase;
	}

	let sourceSdkAccount = sourceCache?.get(sourceAccount);
	if (!sourceSdkAccount) {
		const sourceRecord = await loadAccountOrThrow(
			transport,
			sourceAccount,
			'account_not_found',
			`Source account does not exist on Horizon: ${sourceAccount}`,
		);
		const sequence =
			sourceRecord.sequence != null ? String(sourceRecord.sequence) : '';
		if (!sequence) {
			throw new HorizonTransportError(
				`Source account response missing sequence: ${sourceAccount}`,
				{ kind: 'account_not_found', body: sourceRecord },
			);
		}
		sourceSdkAccount = new Account(sourceAccount, sequence);
		sourceCache?.set(sourceAccount, sourceSdkAccount);
	}

	let destinationRecord = requestCache?.destinations.get(destination);
	if (!destinationRecord) {
		destinationRecord = await loadAccountOrThrow(
			transport,
			destination,
			'destination_not_found',
			`Destination account does not exist on Horizon: ${destination}`,
		);
		requestCache?.destinations.set(destination, destinationRecord);
	}
	if (!destinationCanReceive(destinationRecord, destination, asset, assetName)) {
		throw new HorizonTransportError(`Destination has no trustline for ${assetName}`, {
			kind: 'no_trustline',
		});
	}
	const memoRequired = accountRequiresMemo(destinationRecord);
	if (memoRequired && memo === undefined) {
		throw new HorizonTransportError(
			`SEP-29: destination ${destination} requires a memo (config.memo_required); nothing was built`,
			{ kind: 'memo_required' },
		);
	}

	const fee = await resolveBuildFee(transport, params.fee, params.maxFee, requestCache);
	const now = Math.floor(Date.now() / 1000);
	// Salt maxTime (within Sign window headroom) so two Builds in the same wall-clock
	// second (same amount/memo/seq) can get distinct hashes when saltMax > 0.
	// Salt is hash entropy only — not payment idempotency (F08/F09). Time Limit 3600
	// ⇒ saltMax 0 ⇒ deterministic maxTime class.
	const uniquenessSalt = buildUniquenessSaltSeconds(timeLimit);
	// minTime = now - slack so minor clock skew does not yield tx_too_early, moved back
	// further by a random spread (up to about 12 days) so same-second Builds of one
	// payment almost never share a hash, also at Time Limit 3600 where the salt is 0.
	const timebounds = transport.makeTimeBounds(
		now - MIN_TIME_SLACK_SECONDS - buildMinTimeSpreadSeconds(),
		now + timeLimit + uniquenessSalt,
	);

	const builder = new TransactionBuilder(sourceSdkAccount, {
		fee,
		networkPassphrase: passphrase,
		timebounds,
	}).addOperation(
		Operation.payment({
			destination,
			asset,
			amount,
		}),
	);
	if (memo !== undefined) {
		builder.addMemo(Memo.text(memo));
	}
	const transaction = builder.build();

	return {
		transactionXdr: transaction.toXDR(),
		hash: Buffer.from(transaction.hash()).toString('hex'),
		source: sourceAccount,
		destination,
		amount,
		asset: assetName,
		fee: String(transaction.fee),
		sequence: String(transaction.sequence),
		memo: memo ?? null,
		memoRequired,
	};
}
