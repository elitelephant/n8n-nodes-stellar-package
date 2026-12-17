/**
 * Within-policy checks on a decoded Stellar transaction.
 *
 * Rules:
 * - Maximum Amounts + Allowed Destinations + positive Maximum Fee always required.
 * - Only payment-shaped operations; empty Allowed Operations defaults to payment only (parse).
 * - Amount caps cumulative per asset across the envelope and across Sign items (caller map).
 * - Fee-bump envelopes refused (this Signer signs plain payment envelopes only).
 * - Muxed M destinations refused (align with Build; closes G→M SEP-29 skip).
 * - At least one operation required.
 * - maxTime must be finite, not expired, and within MAX_SIGN_TIME_WINDOW_SECONDS from now.
 * - minTime must not be more than MIN_TIME_FUTURE_SLACK_SECONDS ahead of now.
 * - Non-time (V2) preconditions refused: minAccountSequence, ledger bounds, sequence age/gap,
 *   extra signers (minSeqNum + high seq can brick the wallet).
 * - Sequence above MAX_SIGNABLE_SEQUENCE refused (absurd / brick envelope).
 * - Envelope source must be a G-account; each op.source must be absent or equal that source
 *   (and equal walletPublicKey when the caller supplies one).
 * - pathPaymentStrictReceive: cap sendMax and destAmount (no double-count when same asset).
 * - pathPaymentStrictSend: destMin is a floor only; refuse when destAsset differs from send
 *   (delivery cannot be capped by policy).
 * - hasMemo requires a non-empty payload (empty text / id 0 do not count).
 *
 * Source guard: envelope source must be the wallet G; each op.source must be absent or equal.
 * Pure relative to n8n. Error *message* stays short; details go in *description*.
 */

import {
	Asset,
	extractBaseAddress,
	StrKey,
	type StellarAsset,
} from '../../bundled/stellarBase';
import { MIN_TIME_SLACK_SECONDS } from '../../transport/minTimeSlack';
import { POLICY_LABELS, SIGNABLE_OPERATION_TYPES, type ParsedPolicy } from './policyParse';

const IN_CREDENTIAL = 'in the Stellar Wallet API credential';
const NOT_SIGNED = 'This item was not signed.';

/** Max seconds from “now” that maxTime may extend (Build default window is 300s). */
export const MAX_SIGN_TIME_WINDOW_SECONDS = 3600;

/** Refuse Sign when minTime is further ahead than this slack (clock / griefing). */
export const MIN_TIME_FUTURE_SLACK_SECONDS = MIN_TIME_SLACK_SECONDS;

/** Build sets minTime at least this slack before now (mitigates tx_too_early). */
export const BUILD_MIN_TIME_SLACK_SECONDS = MIN_TIME_SLACK_SECONDS;

/**
 * Refuse envelopes whose sequence is above this (1e18). Real Horizon sequences stay far
 * below; INT64_MAX brick envelopes sit at ~9.22e18.
 */
export const MAX_SIGNABLE_SEQUENCE = BigInt('1000000000000000000');

/** Payment-shaped ops whose amount / asset / destination this module checks. */
export const PAYMENT_TYPES = SIGNABLE_OPERATION_TYPES;

export type PolicyViolation = {
	message: string;
	description: string;
	/** Set on Maximum Amounts refusals (the budget scope applies to them). */
	amountCap?: true;
};

/** What shares one Maximum Amounts budget; the same words as the credential field. */
const BUDGET_SCOPE =
	'per top-level run for this wallet (all Sign items, Loop turns, parallel branches, Agent tool calls, and sub-workflows called from that run share it)';

/** Minimal operation shape from SDK `/base` Transaction.operations. */
export type PolicyOperation = {
	type: string;
	/** Per-op source; absent/null means the envelope source. */
	source?: string | null;
	amount?: string;
	sendAmount?: string;
	sendMax?: string;
	destMin?: string;
	destAmount?: string;
	startingBalance?: string;
	destination?: string;
	asset?: StellarAsset;
	sendAsset?: StellarAsset;
	destAsset?: StellarAsset;
};

/** Transaction fields needed for policy (plain envelopes only — no fee-bump). */
export type PolicyTransaction = {
	fee: string;
	operations: PolicyOperation[];
	/** Envelope source account (G). */
	source?: string;
	/** Envelope sequence number (string decimal). */
	sequence?: string;
	/**
	 * True when any non-time V2 precondition is present (minAccountSequence, ledger bounds,
	 * minAccountSequenceAge/LedgerGap, extraSigners). Time bounds alone are allowed.
	 */
	hasNonTimePreconditions?: boolean;
	/** Unix seconds; must be finite, not expired, and within the sign window. */
	timeBounds?: { minTime?: string | number; maxTime?: string | number };
	hasMemo?: boolean;
	/** True when fromXDR returned a fee-bump (innerTransaction present). */
	isFeeBump?: boolean;
};

type Outflow = {
	amount: string;
	asset: StellarAsset;
	isCeiling: boolean;
	delivered?: StellarAsset;
	destination: string;
};

export type CheckPolicyOptions = {
	/** Running spend across prior Sign items (and prior ops). Written only when commitSpend. */
	spentByAsset?: Map<string, bigint>;
	/**
	 * When false, evaluate caps against a copy of spentByAsset but do not mutate the caller map.
	 * Default true (commit on PASS).
	 */
	commitSpend?: boolean;
	/** Unix seconds; defaults to Date.now()/1000. Injected in tests. */
	nowSeconds?: number;
	/**
	 * Wallet G-account. When set, envelope source and every op.source must match it.
	 * Dry checks may omit this and still require op.source absent or === envelope source.
	 */
	walletPublicKey?: string;
};

/**
 * First policy violation in the transaction, or undefined when within policy.
 * On PASS with commitSpend !== false, outflows are added to `opts.spentByAsset` (created if omitted).
 */
export function checkPolicy(
	policy: ParsedPolicy,
	transaction: PolicyTransaction,
	opts: CheckPolicyOptions = {},
): PolicyViolation | undefined {
	if (transaction.isFeeBump) {
		return {
			message: 'Fee-bump envelopes cannot be signed by this Signer',
			description: `Sign a plain payment envelope (not a fee-bump). ${NOT_SIGNED} Build the inner payment, sign it, then fee-bump elsewhere if needed.`,
		};
	}

	const preconditionViolation = checkSequenceAndPreconditions(transaction);
	if (preconditionViolation !== undefined) {
		return preconditionViolation;
	}

	const timeViolation = checkTimeBounds(transaction, opts.nowSeconds);
	if (timeViolation !== undefined) {
		return timeViolation;
	}

	const { maxFee } = policy;
	if (maxFee === undefined || maxFee <= BigInt(0)) {
		return {
			message: `'${POLICY_LABELS.maxFee}' is missing or zero`,
			description: `This Signer requires a positive '${POLICY_LABELS.maxFee}' ${IN_CREDENTIAL}. ${NOT_SIGNED}`,
		};
	}
	const fee = /^\d+$/.test(transaction.fee) ? BigInt(transaction.fee) : undefined;
	if (fee === undefined || fee > maxFee) {
		const field = POLICY_LABELS.maxFee;
		return {
			message: `The transaction's fee is over '${field}'`,
			description: `The transaction's fee is ${transaction.fee} stroops. '${field}' ${IN_CREDENTIAL} allows up to ${maxFee}. ${NOT_SIGNED} Build the transaction with a lower fee, or raise the limit in the credential.`,
		};
	}

	if (policy.maxAmounts === undefined || policy.maxAmounts.size === 0) {
		return {
			message: `'${POLICY_LABELS.maxAmounts}' is required`,
			description: `Within-policy signing always requires '${POLICY_LABELS.maxAmounts}' ${IN_CREDENTIAL}. ${NOT_SIGNED}`,
		};
	}
	if (policy.allowedDestinations === undefined || policy.allowedDestinations.length === 0) {
		return {
			message: `'${POLICY_LABELS.allowedDestinations}' is required`,
			description: `Within-policy signing always requires '${POLICY_LABELS.allowedDestinations}' ${IN_CREDENTIAL}. ${NOT_SIGNED}`,
		};
	}

	if (!Array.isArray(transaction.operations) || transaction.operations.length === 0) {
		return {
			message: 'The transaction has no operations',
			description: `This Signer only signs envelopes with at least one payment-shaped operation. ${NOT_SIGNED}`,
		};
	}

	const sourceViolation = checkSourceGuard(transaction, opts.walletPublicKey);
	if (sourceViolation !== undefined) {
		return sourceViolation;
	}

	// Copy prior spend so a failing envelope does not mutate the caller's totals.
	const spentByAsset = new Map<string, bigint>(opts.spentByAsset ?? []);

	for (let index = 0; index < transaction.operations.length; index++) {
		const violation = checkOperation(
			policy,
			transaction.operations[index],
			index + 1,
			spentByAsset,
		);
		if (violation !== undefined) {
			return violation;
		}
	}

	const commitSpend = opts.commitSpend !== false;
	if (commitSpend && opts.spentByAsset !== undefined) {
		opts.spentByAsset.clear();
		for (const [key, value] of spentByAsset) {
			opts.spentByAsset.set(key, value);
		}
	}
	return undefined;
}

function checkSourceGuard(
	transaction: PolicyTransaction,
	walletPublicKey?: string,
): PolicyViolation | undefined {
	const envelopeSource =
		typeof transaction.source === 'string' ? transaction.source.trim() : '';
	if (!envelopeSource || !StrKey.isValidEd25519PublicKey(envelopeSource)) {
		return {
			message: 'The transaction source is not a valid G-account',
			description: `This Signer only signs envelopes whose source is the wallet G-account. ${NOT_SIGNED}`,
		};
	}
	if (walletPublicKey !== undefined && envelopeSource !== walletPublicKey) {
		return {
			message: 'The transaction source is not the wallet account',
			description: `The envelope source must be the wallet G-account. ${NOT_SIGNED} Rebuild with the wallet as source, or use the matching wallet credential.`,
		};
	}
	const expected = walletPublicKey ?? envelopeSource;
	for (let index = 0; index < transaction.operations.length; index++) {
		const opSourceRaw = transaction.operations[index]?.source;
		if (opSourceRaw == null || opSourceRaw === '') continue;
		const opSource = String(opSourceRaw).trim();
		if (opSource !== expected) {
			return {
				message: `Operation ${index + 1} source is not the wallet account`,
				description: `Operation ${index + 1} sets a source account that is not the wallet G-account. This Signer does not co-sign foreign operation sources. ${NOT_SIGNED}`,
			};
		}
	}
	return undefined;
}

/**
 * Refuse non-time V2 preconditions and absurdly high sequence numbers.
 * minAccountSequence (even 0) plus a maxed sequence bricks the wallet on accept.
 */
function checkSequenceAndPreconditions(
	transaction: PolicyTransaction,
): PolicyViolation | undefined {
	if (transaction.hasNonTimePreconditions === true) {
		return {
			message: 'The transaction uses non-time preconditions',
			description: `This Signer only allows time bounds (minTime/maxTime). Preconditions such as minAccountSequence, ledger bounds, sequence age/gap, or extra signers are refused — they can push the wallet sequence to a value it cannot recover from. ${NOT_SIGNED} Rebuild with time bounds only (Build does not set these fields).`,
		};
	}
	const rawSeq = transaction.sequence;
	if (rawSeq === undefined || rawSeq === null || rawSeq === '') {
		return undefined;
	}
	const text = String(rawSeq).trim();
	if (!/^\d+$/.test(text)) {
		return {
			message: 'The transaction sequence number is not readable',
			description: `Sequence must be a whole number. ${NOT_SIGNED} Rebuild with the account's next sequence from Horizon.`,
		};
	}
	const sequence = BigInt(text);
	if (sequence > MAX_SIGNABLE_SEQUENCE) {
		return {
			message: 'The transaction sequence number is too high',
			description: `Sequence ${text} is above this Signer's maximum (${MAX_SIGNABLE_SEQUENCE.toString()}). Extremely high sequences can lock the wallet so it cannot send again. ${NOT_SIGNED} Rebuild with the account's next sequence from Horizon (Build does this).`,
		};
	}
	return undefined;
}

function checkTimeBounds(
	transaction: PolicyTransaction,
	nowSeconds = Math.floor(Date.now() / 1000),
): PolicyViolation | undefined {
	const raw = transaction.timeBounds?.maxTime;
	if (raw === undefined || raw === null || raw === '') {
		return {
			message: 'The transaction has no upper time bound',
			description: `Signing requires a finite maxTime (unix seconds). maxTime 0 or missing means the transaction never expires. ${NOT_SIGNED} Rebuild with a finite time bound.`,
		};
	}
	const maxTime = readUnixSeconds(raw);
	if (maxTime === undefined) {
		return {
			message: 'The transaction time bound is not readable',
			description: `maxTime must be a whole number of unix seconds. ${NOT_SIGNED}`,
		};
	}
	if (maxTime <= BigInt(0)) {
		return {
			message: 'The transaction has no upper time bound',
			description: `maxTime is 0 (never expires). ${NOT_SIGNED} Rebuild with a finite maxTime.`,
		};
	}
	const now = BigInt(nowSeconds);
	if (maxTime <= now) {
		return {
			message: 'The transaction time bound has already expired',
			description: `maxTime ${maxTime} is not after the current time. ${NOT_SIGNED} Rebuild with a fresh time bound.`,
		};
	}
	const windowEnd = now + BigInt(MAX_SIGN_TIME_WINDOW_SECONDS);
	if (maxTime > windowEnd) {
		return {
			message: 'The transaction time bound is too far in the future',
			description: `maxTime must be within ${MAX_SIGN_TIME_WINDOW_SECONDS} seconds from now (this Signer's maximum window). ${NOT_SIGNED} Rebuild with a shorter time limit (Build defaults to 300 seconds).`,
		};
	}

	const minRaw = transaction.timeBounds?.minTime;
	if (minRaw !== undefined && minRaw !== null && minRaw !== '') {
		const minTime = readUnixSeconds(minRaw);
		if (minTime === undefined) {
			return {
				message: 'The transaction time bound is not readable',
				description: `minTime must be a whole number of unix seconds. ${NOT_SIGNED}`,
			};
		}
		const minAllowed = now + BigInt(MIN_TIME_FUTURE_SLACK_SECONDS);
		if (minTime > minAllowed) {
			return {
				message: 'The transaction minTime is too far in the future',
				description: `minTime must not be more than ${MIN_TIME_FUTURE_SLACK_SECONDS} seconds ahead of now (otherwise the envelope cannot be submitted yet). ${NOT_SIGNED} Rebuild with a nearer minTime (Build sets minTime at least ${BUILD_MIN_TIME_SLACK_SECONDS} seconds before now).`,
			};
		}
	}
	return undefined;
}

function readUnixSeconds(raw: string | number | bigint): bigint | undefined {
	if (typeof raw === 'bigint') return raw;
	if (typeof raw === 'number' && Number.isFinite(raw)) return BigInt(Math.trunc(raw));
	if (/^\d+$/.test(String(raw).trim())) return BigInt(String(raw).trim());
	return undefined;
}

/**
 * Prefer the envelope that carries operations: fee-bump → flagged refused; else the tx itself.
 * Fee for the limit check is always the outer envelope fee.
 */
function feeToString(fee: unknown): string {
	if (typeof fee === 'string' && /^\d+$/.test(fee)) return fee;
	if (typeof fee === 'number' && Number.isFinite(fee) && fee >= 0 && Number.isInteger(fee)) {
		return String(fee);
	}
	if (typeof fee === 'bigint' && fee >= BigInt(0)) return fee.toString();
	return '';
}

/** True when the memo carries a non-empty payload (SEP-29 satisfying). */
export function memoHasPayload(memo: unknown): boolean {
	if (memo == null || memo === '') return false;
	if (typeof memo === 'string') return memo.trim().length > 0;
	if (typeof memo !== 'object') return false;
	const record = memo as { type?: string; value?: unknown };
	const type = record.type != null ? String(record.type) : 'none';
	if (type === 'none' || type === '' || type === 'undefined') return false;
	if (type === 'text') {
		const value = record.value;
		if (typeof value === 'string') return value.trim().length > 0;
		if (Buffer.isBuffer(value) || value instanceof Uint8Array) return value.length > 0;
		return false;
	}
	if (type === 'id') {
		const value = String(record.value ?? '').trim();
		return value !== '' && value !== '0';
	}
	if (type === 'hash' || type === 'return') {
		const value = record.value;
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

export function policyTransactionFromDecoded(parsed: {
	fee?: string | number | bigint;
	source?: string;
	sequence?: string | number | bigint;
	operations?: PolicyOperation[];
	timeBounds?: { minTime?: string | number; maxTime?: string | number };
	memo?: { type?: string; value?: unknown } | string | null;
	minAccountSequence?: unknown;
	minAccountSequenceAge?: unknown;
	minAccountSequenceLedgerGap?: unknown;
	extraSigners?: unknown;
	ledgerBounds?: unknown;
	innerTransaction?: {
		fee?: string | number | bigint;
		source?: string;
		sequence?: string | number | bigint;
		operations?: PolicyOperation[];
		timeBounds?: { minTime?: string | number; maxTime?: string | number };
		memo?: { type?: string; value?: unknown } | string | null;
		minAccountSequence?: unknown;
		minAccountSequenceAge?: unknown;
		minAccountSequenceLedgerGap?: unknown;
		extraSigners?: unknown;
		ledgerBounds?: unknown;
	};
}): PolicyTransaction {
	const isFeeBump = parsed.innerTransaction != null;
	const opsSource = isFeeBump ? parsed.innerTransaction! : parsed;
	const operations = Array.isArray(opsSource.operations) ? opsSource.operations : [];
	const fee = feeToString(parsed.fee !== undefined ? parsed.fee : opsSource.fee);
	const timeBounds = opsSource.timeBounds ?? parsed.timeBounds;
	const memo = opsSource.memo ?? parsed.memo;
	const source =
		typeof opsSource.source === 'string'
			? opsSource.source
			: typeof parsed.source === 'string'
				? parsed.source
				: undefined;
	const sequence = readSequence(opsSource.sequence ?? parsed.sequence);
	return {
		fee,
		operations,
		source,
		sequence,
		hasNonTimePreconditions: hasNonTimePreconditions(opsSource),
		timeBounds,
		hasMemo: memoHasPayload(memo),
		isFeeBump,
	};
}

/** Sequence as decimal string, or undefined when absent. */
function readSequence(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === '') return undefined;
	if (typeof raw === 'bigint') return raw.toString();
	if (typeof raw === 'number' && Number.isFinite(raw)) return String(Math.trunc(raw));
	const text = String(raw).trim();
	return text === '' ? undefined : text;
}

/**
 * SDK leaves these undefined on plain time-bound envelopes; any defined value means a V2
 * precondition was set (including minAccountSequence 0, which the getter may omit).
 */
export function hasNonTimePreconditions(parsed: {
	minAccountSequence?: unknown;
	minAccountSequenceAge?: unknown;
	minAccountSequenceLedgerGap?: unknown;
	extraSigners?: unknown;
	ledgerBounds?: unknown;
}): boolean {
	return (
		parsed.minAccountSequence !== undefined ||
		parsed.minAccountSequenceAge !== undefined ||
		parsed.minAccountSequenceLedgerGap !== undefined ||
		parsed.extraSigners !== undefined ||
		parsed.ledgerBounds !== undefined
	);
}

function checkOperation(
	policy: ParsedPolicy,
	operation: PolicyOperation,
	operationNumber: number,
	spentByAsset: Map<string, bigint>,
): PolicyViolation | undefined {
	const { type } = operation;
	const outflow = outflowOf(operation);
	const start = `Operation ${operationNumber} of the transaction`;

	if (!isSignableOpType(type)) {
		return {
			message: `Operation ${operationNumber} is ${type}, which this Signer does not allow`,
			description: `${start} is ${type}. This Signer only signs ${listOf([...PAYMENT_TYPES])}. ${NOT_SIGNED}`,
		};
	}

	const { allowedOperations } = policy;
	if (allowedOperations !== undefined) {
		if (!allowedOperations.includes(type)) {
			const field = POLICY_LABELS.allowedOperations;
			return {
				message: `'${field}' doesn't include ${type}`,
				description: `${start} is ${type}. '${field}' ${IN_CREDENTIAL} lists ${allowedOperations.join(', ')}. ${NOT_SIGNED} Build the transaction without that operation, or add ${type} to '${field}'.`,
			};
		}
	}

	if (outflow === undefined) {
		return {
			message: `Operation ${operationNumber} (${type}) is missing amount or destination fields`,
			description: `${start} could not be read as a payment-shaped operation. ${NOT_SIGNED}`,
		};
	}

	if (isMuxedAddress(outflow.destination)) {
		return {
			message: `Operation ${operationNumber} pays a muxed destination`,
			description: `${start} (${type}) uses a muxed M-address. This Signer only signs payments to G-accounts (with a memo when SEP-29 requires one). ${NOT_SIGNED} Rebuild with a G destination.`,
		};
	}

	const { allowedDestinations } = policy;
	if (
		allowedDestinations !== undefined &&
		!isAllowedDestination(allowedDestinations, outflow.destination)
	) {
		const field = POLICY_LABELS.allowedDestinations;
		return {
			message: `'${field}' doesn't include the destination of operation ${operationNumber}`,
			description: `${start} (${type}) pays a destination that isn't in '${field}' ${IN_CREDENTIAL}. ${NOT_SIGNED} Check the destination, or add it to '${field}'.`,
		};
	}

	const { allowedAssets } = policy;
	if (allowedAssets !== undefined) {
		const ends: [StellarAsset, string][] =
			outflow.delivered === undefined
				? [[outflow.asset, 'pays in']]
				: [
						[outflow.asset, 'sends'],
						[outflow.delivered, 'delivers'],
					];
		for (const [end, verb] of ends) {
			if (!allowedAssets.includes(assetKey(end))) {
				const field = POLICY_LABELS.allowedAssets;
				return {
					message: `'${field}' doesn't include an asset of operation ${operationNumber}`,
					description: `${start} (${type}) ${verb} an asset that isn't in '${field}' ${IN_CREDENTIAL}. ${NOT_SIGNED} Use an asset of the list, or add that asset to '${field}'.`,
				};
			}
		}
	}

	if (type === 'pathPaymentStrictSend' || type === 'pathPaymentStrictReceive') {
		const floorViolation = checkPathPaymentFloor(operation, operationNumber);
		if (floorViolation !== undefined) {
			return floorViolation;
		}
	}

	if (type === 'pathPaymentStrictSend') {
		const sendAsset = operation.sendAsset;
		const destAsset = operation.destAsset;
		if (sendAsset == null || destAsset == null) {
			return {
				message: `Operation ${operationNumber} path payment is missing send or dest asset`,
				description: `${start} (pathPaymentStrictSend) must set sendAsset and destAsset. ${NOT_SIGNED}`,
			};
		}
		if (assetKey(sendAsset) !== assetKey(destAsset)) {
			return {
				message: `Operation ${operationNumber} pathPaymentStrictSend delivery cannot be capped`,
				description: `${start} delivers a different asset than it sends. destMin is a minimum floor, not a maximum — this Signer cannot bound delivery with Maximum Amounts. ${NOT_SIGNED} Use pathPaymentStrictReceive, a same-asset path, or a plain payment.`,
			};
		}
	}

	const { maxAmounts } = policy;
	if (maxAmounts !== undefined) {
		const sendCap = applyAmountAgainstCap({
			policy,
			spentByAsset,
			operationNumber,
			start,
			type,
			amountText: outflow.amount,
			asset: outflow.asset,
			isCeiling: outflow.isCeiling,
		});
		if (sendCap !== undefined) {
			return sendCap;
		}

		// StrictReceive: also cap destAmount when dest asset differs (no double-count same asset).
		if (
			type === 'pathPaymentStrictReceive' &&
			operation.destAsset != null &&
			assetKey(operation.destAsset) !== assetKey(outflow.asset)
		) {
			const destAmount = operation.destAmount;
			if (typeof destAmount !== 'string') {
				return {
					message: `Operation ${operationNumber} path payment has no destAmount`,
					description: `${start} (pathPaymentStrictReceive) must set a positive destAmount. ${NOT_SIGNED}`,
				};
			}
			const destCap = applyAmountAgainstCap({
				policy,
				spentByAsset,
				operationNumber,
				start,
				type,
				amountText: destAmount,
				asset: operation.destAsset,
				isCeiling: false,
				role: 'delivers',
			});
			if (destCap !== undefined) {
				return destCap;
			}
		}
	}

	return undefined;
}

function applyAmountAgainstCap(args: {
	policy: ParsedPolicy;
	spentByAsset: Map<string, bigint>;
	operationNumber: number;
	start: string;
	type: string;
	amountText: string;
	asset: StellarAsset;
	isCeiling: boolean;
	role?: string;
}): PolicyViolation | undefined {
	const { maxAmounts } = args.policy;
	if (maxAmounts === undefined) return undefined;
	const key = assetKey(args.asset);
	const limit = maxAmounts.get(key);
	const field = POLICY_LABELS.maxAmounts;
	if (limit === undefined) {
		return {
			message: `'${field}' has no limit for the asset of operation ${args.operationNumber}`,
			description: `${args.start} (${args.type}) ${args.role ?? 'sends'} ${key}, which has no line in '${field}' ${IN_CREDENTIAL}. ${NOT_SIGNED} Use an asset that has a limit, or add a line for that asset to '${field}'.`,
		};
	}
	const sent = readAmountStroops(args.amountText);
	if (sent === undefined) {
		return {
			message: `Operation ${args.operationNumber} amount is not readable`,
			description: `${args.start} (${args.type}) has an amount this node could not parse. ${NOT_SIGNED}`,
		};
	}
	const previous = args.spentByAsset.get(key) ?? BigInt(0);
	const total = previous + sent;
	args.spentByAsset.set(key, total);
	if (sent > limit) {
		const [sends, sendsInFull] = args.isCeiling
			? ['may send', 'may send up to']
			: args.role === 'delivers'
				? ['delivers', 'delivers']
				: ['sends', 'sends'];
		return {
			message: `Operation ${args.operationNumber} ${sends} more than '${field}' allows`,
			description: `${args.start} (${args.type}) ${sendsInFull} ${writeAmount(sent)} ${key}. '${field}' ${IN_CREDENTIAL} allows up to ${writeAmount(limit)} ${key} ${BUDGET_SCOPE}. ${NOT_SIGNED} Lower the amount, or raise the limit in the credential.`,
			amountCap: true,
		};
	}
	if (total > limit) {
		return {
			message: `The transaction exceeds '${field}' for ${key}`,
			description: `This top-level run would send ${writeAmount(total)} ${key} in total from this wallet (counting what it already signed). '${field}' ${IN_CREDENTIAL} allows up to ${writeAmount(limit)} ${key} ${BUDGET_SCOPE}. ${NOT_SIGNED} Lower the amounts, or raise the limit in the credential.`,
			amountCap: true,
		};
	}
	return undefined;
}

function checkPathPaymentFloor(
	operation: PolicyOperation,
	operationNumber: number,
): PolicyViolation | undefined {
	const start = `Operation ${operationNumber} of the transaction`;
	if (operation.type === 'pathPaymentStrictSend') {
		const destMin = operation.destMin;
		if (typeof destMin !== 'string') {
			return {
				message: `Operation ${operationNumber} path payment has no destMin`,
				description: `${start} (pathPaymentStrictSend) must set a positive destMin. ${NOT_SIGNED}`,
			};
		}
		const floor = readAmountStroops(destMin);
		if (floor === undefined || floor <= BigInt(0)) {
			return {
				message: `Operation ${operationNumber} path payment destMin is not positive`,
				description: `${start} destMin must be a positive amount (dust floors are refused). ${NOT_SIGNED}`,
			};
		}
		const send = readAmountStroops(operation.sendAmount ?? '');
		// Refuse extreme dust: destMin must be at least 1 stroop and not below 0.01% of send when send known.
		// This is anti-dust only — destMin is not a delivery maximum.
		if (send !== undefined && send > BigInt(0)) {
			const minFloor = send / BigInt(10_000); // 0.01% of send
			const required = minFloor > BigInt(0) ? minFloor : BigInt(1);
			if (floor < required) {
				return {
					message: `Operation ${operationNumber} path payment destMin is dust relative to sendAmount`,
					description: `${start} destMin must be at least 0.01% of sendAmount (and > 0). ${NOT_SIGNED}`,
				};
			}
		}
	}
	if (operation.type === 'pathPaymentStrictReceive') {
		const destAmount = operation.destAmount;
		if (typeof destAmount !== 'string') {
			return {
				message: `Operation ${operationNumber} path payment has no destAmount`,
				description: `${start} (pathPaymentStrictReceive) must set a positive destAmount. ${NOT_SIGNED}`,
			};
		}
		const delivered = readAmountStroops(destAmount);
		if (delivered === undefined || delivered <= BigInt(0)) {
			return {
				message: `Operation ${operationNumber} path payment destAmount is not positive`,
				description: `${start} destAmount must be a positive amount. ${NOT_SIGNED}`,
			};
		}
	}
	return undefined;
}

function isSignableOpType(type: string): boolean {
	return (PAYMENT_TYPES as readonly string[]).includes(type);
}

function isMuxedAddress(destination: string): boolean {
	return destination.startsWith('M') || StrKey.isValidMed25519PublicKey(destination);
}

function outflowOf(operation: PolicyOperation): Outflow | undefined {
	switch (operation.type) {
		case 'payment':
			if (
				typeof operation.amount !== 'string' ||
				operation.asset == null ||
				typeof operation.destination !== 'string'
			) {
				return undefined;
			}
			return {
				amount: operation.amount,
				asset: operation.asset,
				isCeiling: false,
				destination: operation.destination,
			};
		case 'pathPaymentStrictSend':
			if (
				typeof operation.sendAmount !== 'string' ||
				operation.sendAsset == null ||
				typeof operation.destination !== 'string'
			) {
				return undefined;
			}
			return {
				amount: operation.sendAmount,
				asset: operation.sendAsset,
				isCeiling: false,
				delivered: operation.destAsset,
				destination: operation.destination,
			};
		case 'pathPaymentStrictReceive':
			if (
				typeof operation.sendMax !== 'string' ||
				operation.sendAsset == null ||
				typeof operation.destination !== 'string'
			) {
				return undefined;
			}
			return {
				amount: operation.sendMax,
				asset: operation.sendAsset,
				isCeiling: true,
				delivered: operation.destAsset,
				destination: operation.destination,
			};
		case 'createAccount':
			if (
				typeof operation.startingBalance !== 'string' ||
				typeof operation.destination !== 'string'
			) {
				return undefined;
			}
			return {
				amount: operation.startingBalance,
				asset: Asset.native(),
				isCeiling: false,
				destination: operation.destination,
			};
		default:
			return undefined;
	}
}

/**
 * G entry allows that G account only (muxed M of it is refused elsewhere).
 * An M entry would only allow itself — but muxed destinations are refused for Sign.
 */
export function isAllowedDestination(allowed: string[], destination: string): boolean {
	if (allowed.includes(destination)) {
		return true;
	}
	if (!StrKey.isValidMed25519PublicKey(destination)) {
		return false;
	}
	try {
		return allowed.includes(extractBaseAddress(destination));
	} catch {
		return false;
	}
}

export function assetKey(asset: StellarAsset): string {
	return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`;
}

/** Destinations that need SEP-29 memo checks (G payment-shaped only; M never listed). */
export function paymentDestinationsOf(transaction: PolicyTransaction): string[] {
	const out: string[] = [];
	for (const op of transaction.operations) {
		// createAccount destinations cannot exist on Horizon yet — SEP-29 N/A (no TOCTOU).
		if (op.type === 'createAccount') continue;
		const flow = outflowOf(op);
		if (flow === undefined) continue;
		if (isMuxedAddress(flow.destination)) continue;
		if (!out.includes(flow.destination)) out.push(flow.destination);
	}
	return out;
}

const STROOPS_PER_UNIT = BigInt(10_000_000);
const MAX_STROOPS = BigInt('9223372036854775807');

function readAmountStroops(text: string): bigint | undefined {
	const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
	if (match === null) {
		return undefined;
	}
	const stroops =
		BigInt(match[1]) * STROOPS_PER_UNIT + BigInt((match[2] ?? '').padEnd(7, '0'));
	return stroops > MAX_STROOPS ? undefined : stroops;
}

function writeAmount(stroops: bigint): string {
	const decimals = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0').replace(/0+$/, '');
	const units = (stroops / STROOPS_PER_UNIT).toString();
	return decimals === '' ? units : `${units}.${decimals}`;
}

function listOf(names: string[]): string {
	if (names.length === 0) return '';
	if (names.length === 1) return names[0];
	return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
