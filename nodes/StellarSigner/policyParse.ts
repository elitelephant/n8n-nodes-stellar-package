/**
 * Fail-closed policy + secret-key field parser for stellarWalletApi.
 * Illegible fields invalidate the whole policy (never treated as “no limit”).
 * Error text names the field and how to fix it; it never echoes entered values
 * (a secret key pasted into a policy field by mistake must not leak).
 *
 * Pure relative to n8n. Uses bundled `/base` StrKey / Asset only.
 */

import { Asset, StrKey } from '../../bundled/stellarBase';
import { MIN_FEE_STROOPS } from '../../transport/feeDefaults';

export const POLICY_LABELS = {
	secretKey: 'Secret Key',
	allowedOperations: 'Allowed Operations',
	maxAmounts: 'Maximum Amounts',
	allowedAssets: 'Allowed Assets',
	allowedDestinations: 'Allowed Destinations',
	maxFee: 'Maximum Fee',
	allowMessageSigning: 'Allow Message Signing',
} as const;

export type PolicyFieldLabel = (typeof POLICY_LABELS)[keyof typeof POLICY_LABELS];

/**
 * Operation types this Signer may authorize (payment-shaped only).
 * Listing accountMerge / setOptions / invokeHostFunction is rejected at parse time.
 */
export const SIGNABLE_OPERATION_TYPES = [
	'payment',
	'pathPaymentStrictSend',
	'pathPaymentStrictReceive',
	'createAccount',
] as const;

/** @deprecated Use SIGNABLE_OPERATION_TYPES — Signer no longer accepts the full SDK op list. */
export const KNOWN_OPERATION_TYPES = SIGNABLE_OPERATION_TYPES;

const HOW_TO_WRITE_OPERATIONS =
	'Write one operation type per line: payment, pathPaymentStrictSend, pathPaymentStrictReceive, or createAccount. Leave empty to allow payment only. Other Stellar operations (for example accountMerge or setOptions) are not allowed for this Signer.';
const HOW_TO_WRITE_AMOUNTS =
	'Write one limit per line as asset=amount: XLM=100 or native=100, or CODE:ISSUER=100, with up to 7 decimals.';
const HOW_TO_WRITE_ASSETS =
	'Write one asset per line: XLM or native, or CODE:ISSUER with a valid issuing account.';
const HOW_TO_WRITE_DESTINATIONS =
	'Write one G-account per line (56 characters starting with G). Muxed M-addresses are not signed by this Signer.';

const NO_FEE_LIMIT = BigInt(0);
const STROOPS_PER_UNIT = BigInt(10_000_000);
const MAX_STROOPS = BigInt('9223372036854775807');

export type ParsedPolicy = {
	allowedOperations?: string[];
	/** Amount caps in stroops; key is XLM or CODE:ISSUER. */
	maxAmounts?: Map<string, bigint>;
	allowedAssets?: string[];
	allowedDestinations?: string[];
	maxFee?: bigint;
	allowMessageSigning: boolean;
};

export type PolicyProblem = {
	field: PolicyFieldLabel;
	problem: string;
	fix: string;
};

export type PolicyParseResult =
	| { ok: true; policy: ParsedPolicy }
	| { ok: false; invalid: PolicyProblem };

export type SecretKeyParseResult =
	| { ok: true }
	| { ok: false; invalid: PolicyProblem };

export type WalletFieldsParseResult =
	| { ok: true; policy: ParsedPolicy }
	| { ok: false; invalid: PolicyProblem };

/**
 * Validate secret seed format without returning or echoing the value.
 */
export function parseSecretKeyFormat(value: unknown): SecretKeyParseResult {
	if (value === undefined || value === null || value === '') {
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.secretKey,
				problem: 'is missing',
				fix: 'Enter a Stellar secret seed (56 characters starting with S) in the credential.',
			},
		};
	}
	if (typeof value !== 'string') {
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.secretKey,
				problem: 'is not text',
				fix: 'Enter a Stellar secret seed (56 characters starting with S) in the credential.',
			},
		};
	}
	const trimmed = value.trim();
	if (!StrKey.isValidEd25519SecretSeed(trimmed)) {
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.secretKey,
				problem: 'is not a valid Stellar secret seed',
				fix: 'Enter a Stellar secret seed (56 characters starting with S) in the credential.',
			},
		};
	}
	return { ok: true };
}

/**
 * Parse policy fields fail-closed. Empty lists omit that limit; illegible input is invalid.
 */
export function parsePolicyFields(
	credential: Record<string, unknown> | undefined,
): PolicyParseResult {
	const allowMessageSigning = credential?.allowMessageSigning ?? false;
	if (typeof allowMessageSigning !== 'boolean') {
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.allowMessageSigning,
				problem: 'is not on or off',
				fix: 'Set Allow Message Signing to true or false in the credential.',
			},
		};
	}

	const policy: ParsedPolicy = { allowMessageSigning };

	const allowedOperations = readList(
		credential?.allowedOperations,
		POLICY_LABELS.allowedOperations,
		'an operation type',
		HOW_TO_WRITE_OPERATIONS,
		(text) =>
			SIGNABLE_OPERATION_TYPES.find((name) => name.toLowerCase() === text.toLowerCase()),
	);
	if (!Array.isArray(allowedOperations)) {
		return { ok: false, invalid: allowedOperations };
	}
	// Empty list → payment only (path payments / createAccount need an explicit line).
	policy.allowedOperations =
		allowedOperations.length > 0 ? allowedOperations : ['payment'];

	const maxAmounts = readMaxAmounts(credential?.maxAmounts);
	if (!(maxAmounts instanceof Map)) {
		return { ok: false, invalid: maxAmounts };
	}
	if (maxAmounts.size > 0) {
		policy.maxAmounts = maxAmounts;
	}

	const allowedAssets = readList(
		credential?.allowedAssets,
		POLICY_LABELS.allowedAssets,
		'an asset',
		HOW_TO_WRITE_ASSETS,
		readAssetKey,
	);
	if (!Array.isArray(allowedAssets)) {
		return { ok: false, invalid: allowedAssets };
	}
	if (allowedAssets.length > 0) {
		policy.allowedAssets = allowedAssets;
	}

	const allowedDestinations = readList(
		credential?.allowedDestinations,
		POLICY_LABELS.allowedDestinations,
		'a Stellar G-account',
		HOW_TO_WRITE_DESTINATIONS,
		(text) => (StrKey.isValidEd25519PublicKey(text) ? text : undefined),
	);
	if (!Array.isArray(allowedDestinations)) {
		return { ok: false, invalid: allowedDestinations };
	}
	if (allowedDestinations.length > 0) {
		policy.allowedDestinations = allowedDestinations;
	}

	const maxFee = readMaxFee(credential?.maxFee);
	if (typeof maxFee !== 'bigint') {
		return { ok: false, invalid: maxFee };
	}
	if (maxFee <= NO_FEE_LIMIT) {
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.maxFee,
				problem: 'must be a positive number of stroops',
				fix: 'Enter the highest fee as a whole number of stroops greater than 0 (for example 1000). 0 (no fee limit) is not allowed for this Signer.',
			},
		};
	}
	if (maxFee < BigInt(MIN_FEE_STROOPS)) {
		// One rule for the credential Test and for Sign: a limit under the network
		// minimum fee could never sign a transaction.
		return {
			ok: false,
			invalid: {
				field: POLICY_LABELS.maxFee,
				problem: `is below the network minimum of ${MIN_FEE_STROOPS} stroops`,
				fix: `Enter the highest fee as a whole number of stroops, at least ${MIN_FEE_STROOPS} (for example 1000). Every Stellar operation pays at least ${MIN_FEE_STROOPS} stroops.`,
			},
		};
	}
	policy.maxFee = maxFee;

	return { ok: true, policy };
}

/**
 * Secret format + policy parse. Does not return the secret.
 */
export function parseWalletCredentialFields(
	credential: Record<string, unknown> | undefined,
): WalletFieldsParseResult {
	const secret = parseSecretKeyFormat(credential?.secretKey);
	if (!secret.ok) {
		return secret;
	}
	return parsePolicyFields(credential);
}

/** Stable English message for NodeOperationError (no entered values). */
export function formatPolicyProblem(problem: PolicyProblem): string {
	return `'${problem.field}' ${problem.problem}. ${problem.fix}`;
}

function readList(
	value: unknown,
	field: PolicyFieldLabel,
	entryName: string,
	fix: string,
	readEntry: (text: string) => string | undefined,
): string[] | PolicyProblem {
	const lines = linesOf(value);
	if (lines === undefined) {
		return { field, problem: 'is not text', fix };
	}
	const entries: string[] = [];
	for (const { text, lineNumber } of lines) {
		const entry = readEntry(text);
		if (entry === undefined) {
			return {
				field,
				problem: `has a line that isn't ${entryName} (line ${lineNumber})`,
				fix,
			};
		}
		if (!entries.includes(entry)) {
			entries.push(entry);
		}
	}
	return entries;
}

function readMaxAmounts(value: unknown): Map<string, bigint> | PolicyProblem {
	const field = POLICY_LABELS.maxAmounts;
	const lines = linesOf(value);
	if (lines === undefined) {
		return { field, problem: 'is not text', fix: HOW_TO_WRITE_AMOUNTS };
	}
	const limits = new Map<string, bigint>();
	for (const { text, lineNumber } of lines) {
		const parts = text.split('=');
		const asset = parts.length === 2 ? readAssetKey(parts[0].trim()) : undefined;
		const amount = parts.length === 2 ? readAmountStroops(parts[1].trim()) : undefined;
		if (asset === undefined || amount === undefined) {
			return {
				field,
				problem: `has a line that isn't an asset and an amount (line ${lineNumber})`,
				fix: HOW_TO_WRITE_AMOUNTS,
			};
		}
		if (limits.has(asset)) {
			return {
				field,
				problem: `has the same asset on two lines (line ${lineNumber})`,
				fix: HOW_TO_WRITE_AMOUNTS,
			};
		}
		limits.set(asset, amount);
	}
	return limits;
}

function readMaxFee(value: unknown): bigint | PolicyProblem {
	if (value === undefined || value === null) {
		return NO_FEE_LIMIT;
	}
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
		return BigInt(value);
	}
	if (typeof value === 'string') {
		const text = value.trim();
		if (text === '') {
			return NO_FEE_LIMIT;
		}
		if (/^\d+$/.test(text)) {
			return BigInt(text);
		}
	}
	return {
		field: POLICY_LABELS.maxFee,
		problem: 'is not a whole number of stroops',
		fix: 'Enter the highest fee as a whole number of stroops greater than 0 (for example 1000).',
	};
}

function readAssetKey(text: string): string | undefined {
	if (text.toUpperCase() === 'XLM' || text.toLowerCase() === 'native') {
		return 'XLM';
	}
	const parts = text.split(':');
	if (parts.length !== 2 || parts[0] === '' || parts[1] === '') {
		return undefined;
	}
	try {
		const asset = new Asset(parts[0], parts[1]);
		return asset.isNative() ? 'XLM' : `${asset.getCode()}:${asset.getIssuer()}`;
	} catch {
		return undefined;
	}
}

function readAmountStroops(text: string): bigint | undefined {
	const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text);
	if (match === null) {
		return undefined;
	}
	const stroops =
		BigInt(match[1]) * STROOPS_PER_UNIT + BigInt((match[2] ?? '').padEnd(7, '0'));
	return stroops > MAX_STROOPS ? undefined : stroops;
}

function linesOf(value: unknown): { text: string; lineNumber: number }[] | undefined {
	if (value === undefined || value === null) {
		return [];
	}
	if (typeof value !== 'string') {
		return undefined;
	}
	return value
		.split('\n')
		.map((line, index) => ({ text: line.trim(), lineNumber: index + 1 }))
		.filter(({ text }) => text !== '');
}
