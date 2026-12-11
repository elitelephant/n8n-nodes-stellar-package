/**
 * Within-policy checks on a decoded Stellar transaction (Instaward D2 Lote 4).
 *
 * Contrast: Encendidos `policy.ts` checkPolicy behaviour (amounts, assets, destinations,
 * operations, fee). Implementation uses Instaward `ParsedPolicy` + bundled `/base` only.
 * Pure relative to n8n. Error *message* stays short; details go in *description* so n8n
 * does not rewrite the message when it overlaps Node error-code heuristics.
 */

import {
	Asset,
	extractBaseAddress,
	StrKey,
	type StellarAsset,
} from '../../bundled/stellarBase';
import { POLICY_LABELS, type ParsedPolicy } from './policyParse';

const IN_CREDENTIAL = 'in the Stellar Wallet API credential';
const NOT_SIGNED = 'This item was not signed.';

/** Payment-shaped ops whose amount / asset / destination this module checks. */
const PAYMENT_TYPES = [
	'payment',
	'pathPaymentStrictSend',
	'pathPaymentStrictReceive',
	'createAccount',
] as const;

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
	const { maxFee } = policy;
	if (maxFee !== undefined) {
		const fee = /^\d+$/.test(transaction.fee) ? BigInt(transaction.fee) : undefined;
		if (fee === undefined || fee > maxFee) {
			const field = POLICY_LABELS.maxFee;
			return {
				message: `The transaction's fee is over '${field}'`,
				description: `The transaction's fee is ${transaction.fee} stroops. '${field}' ${IN_CREDENTIAL} allows up to ${maxFee}. ${NOT_SIGNED} Build the transaction with a lower fee, or raise the limit in the credential.`,
			};
		}
	}

	for (let index = 0; index < transaction.operations.length; index++) {
		const violation = checkOperation(policy, transaction.operations[index], index + 1);
		if (violation !== undefined) {
			return violation;
		}
	}
	return undefined;
}

/**
 * Prefer the envelope that carries operations: fee-bump → inner; else the transaction itself.
 * Fee for the limit check is always the outer envelope fee.
 */
export function policyTransactionFromDecoded(parsed: {
	fee?: string;
	operations?: PolicyOperation[];
	innerTransaction?: { fee?: string; operations?: PolicyOperation[] };
}): PolicyTransaction {
	const inner = parsed.innerTransaction;
	const opsSource = inner ?? parsed;
	const operations = Array.isArray(opsSource.operations) ? opsSource.operations : [];
	const fee =
		typeof parsed.fee === 'string'
			? parsed.fee
			: typeof opsSource.fee === 'string'
				? opsSource.fee
				: '';
	return { fee, operations };
}

function checkOperation(
	policy: ParsedPolicy,
	operation: PolicyOperation,
	operationNumber: number,
): PolicyViolation | undefined {
	const { type } = operation;
	const outflow = outflowOf(operation);
	const start = `Operation ${operationNumber} of the transaction`;

	const { allowedOperations } = policy;
	if (allowedOperations !== undefined) {
		if (!allowedOperations.includes(type)) {
			const field = POLICY_LABELS.allowedOperations;
			return {
				message: `'${field}' doesn't include ${type}`,
				description: `${start} is ${type}. '${field}' ${IN_CREDENTIAL} lists ${allowedOperations.join(', ')}. ${NOT_SIGNED} Build the transaction without that operation, or add ${type} to '${field}'.`,
			};
		}
	} else if (limitsPayments(policy) && outflow === undefined) {
		return {
			message: `This credential signs only payments, and operation ${operationNumber} is ${type}`,
			description: `The Stellar Wallet API credential has limits on amounts, destinations or assets, and this node checks them only on ${listOf([...PAYMENT_TYPES])} operations. ${NOT_SIGNED} To sign ${type} with this credential, list it in '${POLICY_LABELS.allowedOperations}' together with the payment types it should sign.`,
		};
	}

	if (outflow === undefined) {
		return undefined;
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
		if (sent === undefined || sent > limit) {
			const [sends, sendsInFull] = outflow.isCeiling
				? ['may send', 'may send up to']
				: ['sends', 'sends'];
			const amount = sent === undefined ? outflow.amount : writeAmount(sent);
			return {
				message: `Operation ${operationNumber} ${sends} more than '${field}' allows`,
				description: `${start} (${type}) ${sendsInFull} ${amount} ${key}. '${field}' ${IN_CREDENTIAL} allows up to ${writeAmount(limit)} ${key} per operation. ${NOT_SIGNED} Lower the amount, or raise the limit in the credential.`,
			};
		}
	}

	return undefined;
}

function limitsPayments(policy: ParsedPolicy): boolean {
	return (
		policy.maxAmounts !== undefined ||
		policy.allowedAssets !== undefined ||
		policy.allowedDestinations !== undefined
	);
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
