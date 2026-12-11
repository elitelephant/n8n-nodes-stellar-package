/**
 * Within-policy checks on a decoded Stellar transaction (Instaward D2).
 *
 * Rules (hostile-audit fixes 2026-12-11):
 * - Only payment-shaped operations may be signed (payment, pathPayment*, createAccount).
 * - Amount / destination / asset limits always apply to those ops.
 * - Amount caps are cumulative per asset across the envelope (not only per op).
 * - Maximum Fee is required (parse already rejects 0); fee is always checked.
 * - maxTime === 0 (no upper time bound) is refused.
 *
 * Pure relative to n8n. Error *message* stays short; details go in *description*.
 */

import {
	Asset,
	extractBaseAddress,
	StrKey,
	type StellarAsset,
} from '../../bundled/stellarBase';
import { POLICY_LABELS, SIGNABLE_OPERATION_TYPES, type ParsedPolicy } from './policyParse';

const IN_CREDENTIAL = 'in the Stellar Wallet API credential';
const NOT_SIGNED = 'This item was not signed.';

/** Payment-shaped ops whose amount / asset / destination this module checks. */
export const PAYMENT_TYPES = SIGNABLE_OPERATION_TYPES;

export type PolicyViolation = {
	message: string;
	description: string;
};

/** Minimal operation shape from SDK `/base` Transaction.operations. */
export type PolicyOperation = {
	type: string;
	amount?: string;
	sendAmount?: string;
	sendMax?: string;
	startingBalance?: string;
	destination?: string;
	asset?: StellarAsset;
	sendAsset?: StellarAsset;
	destAsset?: StellarAsset;
};

/** Transaction (or fee-bump inner) fields needed for policy. */
export type PolicyTransaction = {
	fee: string;
	operations: PolicyOperation[];
	/** Unix seconds; maxTime 0 means “no upper bound” and is refused. */
	timeBounds?: { minTime?: string | number; maxTime?: string | number };
	hasMemo?: boolean;
};

type Outflow = {
	amount: string;
	asset: StellarAsset;
	isCeiling: boolean;
	delivered?: StellarAsset;
	destination: string;
};

/**
 * First policy violation in the transaction, or undefined when within policy.
 * Checks every operation (any source account): the key may co-sign.
 */
export function checkPolicy(
	policy: ParsedPolicy,
	transaction: PolicyTransaction,
): PolicyViolation | undefined {
	const timeViolation = checkTimeBounds(transaction);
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

	const spentByAsset = new Map<string, bigint>();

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
	return undefined;
}

function checkTimeBounds(transaction: PolicyTransaction): PolicyViolation | undefined {
	const raw = transaction.timeBounds?.maxTime;
	if (raw === undefined || raw === null || raw === '') {
		return {
			message: 'The transaction has no upper time bound',
			description: `Signing requires a finite maxTime (unix seconds). maxTime 0 or missing means the transaction never expires. ${NOT_SIGNED} Rebuild with a finite time bound.`,
		};
	}
	const maxTime =
		typeof raw === 'bigint'
			? raw
			: typeof raw === 'number' && Number.isFinite(raw)
				? BigInt(Math.trunc(raw))
				: /^\d+$/.test(String(raw).trim())
					? BigInt(String(raw).trim())
					: undefined;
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
	return undefined;
}

/**
 * Prefer the envelope that carries operations: fee-bump → inner; else the transaction itself.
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

export function policyTransactionFromDecoded(parsed: {
	fee?: string | number | bigint;
	operations?: PolicyOperation[];
	timeBounds?: { minTime?: string | number; maxTime?: string | number };
	memo?: { type?: string } | string | null;
	innerTransaction?: {
		fee?: string | number | bigint;
		operations?: PolicyOperation[];
		timeBounds?: { minTime?: string | number; maxTime?: string | number };
		memo?: { type?: string } | string | null;
	};
}): PolicyTransaction {
	const inner = parsed.innerTransaction;
	const opsSource = inner ?? parsed;
	const operations = Array.isArray(opsSource.operations) ? opsSource.operations : [];
	// Outer envelope fee is what the signer pays (fee-bump outer, else the tx itself).
	const fee = feeToString(parsed.fee !== undefined ? parsed.fee : opsSource.fee);
	const timeBounds = opsSource.timeBounds ?? parsed.timeBounds;
	const memo = opsSource.memo ?? parsed.memo;
	const hasMemo =
		memo != null &&
		memo !== '' &&
		!(typeof memo === 'object' && (memo.type === 'none' || memo.type === undefined));
	return { fee, operations, timeBounds, hasMemo };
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
			description: `${start} is ${type}. This Signer only signs ${listOf([...PAYMENT_TYPES])}. ${NOT_SIGNED} Do not list non-payment operations in '${POLICY_LABELS.allowedOperations}'.`,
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

	// Payment-shaped ops always run amount / destination / asset checks when those bounds exist.
	if (outflow === undefined) {
		return {
			message: `Operation ${operationNumber} (${type}) is missing amount or destination fields`,
			description: `${start} could not be read as a payment-shaped operation. ${NOT_SIGNED}`,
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

	const { maxAmounts } = policy;
	if (maxAmounts !== undefined) {
		const key = assetKey(outflow.asset);
		const limit = maxAmounts.get(key);
		const field = POLICY_LABELS.maxAmounts;
		if (limit === undefined) {
			return {
				message: `'${field}' has no limit for the asset of operation ${operationNumber}`,
				description: `${start} (${type}) sends ${key}, which has no line in '${field}' ${IN_CREDENTIAL}. ${NOT_SIGNED} Use an asset that has a limit, or add a line for that asset to '${field}'.`,
			};
		}
		const sent = readAmountStroops(outflow.amount);
		if (sent === undefined) {
			return {
				message: `Operation ${operationNumber} amount is not readable`,
				description: `${start} (${type}) has an amount this node could not parse. ${NOT_SIGNED}`,
			};
		}
		const previous = spentByAsset.get(key) ?? BigInt(0);
		const total = previous + sent;
		spentByAsset.set(key, total);
		if (sent > limit) {
			const [sends, sendsInFull] = outflow.isCeiling
				? ['may send', 'may send up to']
				: ['sends', 'sends'];
			return {
				message: `Operation ${operationNumber} ${sends} more than '${field}' allows`,
				description: `${start} (${type}) ${sendsInFull} ${writeAmount(sent)} ${key}. '${field}' ${IN_CREDENTIAL} allows up to ${writeAmount(limit)} ${key} per operation. ${NOT_SIGNED} Lower the amount, or raise the limit in the credential.`,
			};
		}
		if (total > limit) {
			return {
				message: `The transaction exceeds '${field}' for ${key}`,
				description: `Operations in this envelope send ${writeAmount(total)} ${key} in total. '${field}' ${IN_CREDENTIAL} allows up to ${writeAmount(limit)} ${key} for the whole transaction. ${NOT_SIGNED} Lower the amounts, split the payments, or raise the limit.`,
			};
		}
	}

	return undefined;
}

function isSignableOpType(type: string): boolean {
	return (PAYMENT_TYPES as readonly string[]).includes(type);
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

/** A G entry allows that account and any muxed M of it; an M entry allows only itself. */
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

/** Destinations that need SEP-29 memo checks (payment-shaped, non-muxed). */
export function paymentDestinationsOf(transaction: PolicyTransaction): string[] {
	const out: string[] = [];
	for (const op of transaction.operations) {
		const flow = outflowOf(op);
		if (flow === undefined) continue;
		if (flow.destination.startsWith('M')) continue;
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
