/**
 * Product policy guard for Stellar Signer (Instaward D2).
 *
 * Decided 2026-12-10:
 * - Emptiness **B**: no policy when Maximum Amounts OR Allowed Destinations is empty
 *   OR Maximum Fee is missing / zero (unlimited fee is not a product policy).
 * - Refuse scope **1D / always**: refuse on every execute path when emptiness says no policy
 *   (not only when running as an AI Agent tool). Exceeds SOW “As a tool…” for safety.
 *
 * Pure module: no n8n imports.
 */

export type PolicyFields = {
	allowedOperations?: unknown;
	maxAmounts?: unknown;
	allowedAssets?: unknown;
	allowedDestinations?: unknown;
	maxFee?: unknown;
	allowMessageSigning?: unknown;
	policyEnabled?: unknown;
};

/** Product emptiness letter (B). */
export const PRODUCT_EMPTINESS = 'B' as const;

/** FAQ D / 1D: refuse without policy on every path. */
export type RefuseScope = 'as-tool-only' | 'always';

export const PRODUCT_REFUSE_SCOPE: RefuseScope = 'always';

/** Stable English *why* strings for NodeOperationError / Agent error.message. */
export const WHY = {
	noPolicyB:
		'Signing refused: wallet credential has no policy. Maximum Amounts, Allowed Destinations, and Maximum Fee (non-zero) must all be set.',
	missingMaxAmounts:
		'Signing refused: wallet policy is incomplete — Maximum Amounts is empty.',
	missingAllowedDestinations:
		'Signing refused: wallet policy is incomplete — Allowed Destinations is empty.',
	missingMaxFee:
		'Signing refused: wallet policy is incomplete — Maximum Fee must be a positive number of stroops (0 means no fee limit and is refused).',
} as const;

export type WhyCode = keyof typeof WHY;

/**
 * Blank / missing list for emptiness B.
 * Non-string values count as blank (fail-closed): parsePolicyFields will still
 * reject illegible fields; the guard must not treat them as “bounds present”.
 */
export function isBlankList(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value !== 'string') return true;
	return (
		value
			.split(/[\n,]/)
			.map((line) => line.trim())
			.filter(Boolean).length === 0
	);
}

/** Missing or non-positive Maximum Fee (0 / empty = unlimited = no product policy). */
export function isBlankOrZeroFee(value: unknown): boolean {
	if (value === undefined || value === null || value === '') return true;
	if (typeof value === 'number') {
		return !Number.isFinite(value) || value <= 0;
	}
	if (typeof value === 'string') {
		const text = value.trim();
		if (text === '') return true;
		if (!/^\d+$/.test(text)) return true;
		try {
			return BigInt(text) <= BigInt(0);
		} catch {
			return true;
		}
	}
	return true;
}

/**
 * Emptiness B — missing minimum bounds.
 * No policy when maxAmounts blank OR allowedDestinations blank OR maxFee blank/zero.
 */
export function isNoPolicyB(fields: PolicyFields): boolean {
	return (
		isBlankList(fields.maxAmounts) ||
		isBlankList(fields.allowedDestinations) ||
		isBlankOrZeroFee(fields.maxFee)
	);
}

/**
 * Which *why* applies under emptiness B.
 * Prefer the combined message when several bounds are missing; otherwise the specific field.
 */
export function whyNoPolicyB(fields: PolicyFields): string | null {
	const missingAmounts = isBlankList(fields.maxAmounts);
	const missingDestinations = isBlankList(fields.allowedDestinations);
	const missingFee = isBlankOrZeroFee(fields.maxFee);
	const missingCount =
		Number(missingAmounts) + Number(missingDestinations) + Number(missingFee);
	if (missingCount === 0) return null;
	if (missingCount > 1) return WHY.noPolicyB;
	if (missingAmounts) return WHY.missingMaxAmounts;
	if (missingDestinations) return WHY.missingAllowedDestinations;
	return WHY.missingMaxFee;
}

/**
 * Should this execute path refuse?
 * Under product 1D (`always`), `asTool` is ignored once emptiness B says no policy.
 * `as-tool-only` remains available for SOW-literal contrast tests.
 */
export function shouldRefuse(args: {
	fields: PolicyFields;
	asTool?: boolean;
	scope?: RefuseScope;
}): boolean {
	const scope = args.scope ?? PRODUCT_REFUSE_SCOPE;
	if (!isNoPolicyB(args.fields)) return false;
	if (scope === 'always') return true;
	return args.asTool === true;
}

/**
 * Evaluate product refuse + canonical why in one call.
 */
export function evaluatePolicyGuard(args: {
	fields: PolicyFields;
	asTool?: boolean;
	scope?: RefuseScope;
}): { refuse: boolean; why: string | null } {
	const refuse = shouldRefuse(args);
	return {
		refuse,
		why: refuse ? whyNoPolicyB(args.fields) : null,
	};
}
