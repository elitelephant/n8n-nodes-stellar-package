/**
 * Product policy guard for Stellar Signer (Instaward D2).
 *
 * Decided 2026-12-10:
 * - Emptiness **B**: no policy when Maximum Amounts OR Allowed Destinations is empty.
 * - Refuse scope **1D / always**: refuse on every execute path when emptiness says no policy
 *   (not only when running as an AI Agent tool). Exceeds SOW “As a tool…” for safety.
 *
 * Pure module: no n8n imports. Lote 2 wires this into Signer.execute.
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
		'Signing refused: wallet credential has no policy. Maximum Amounts and Allowed Destinations must both be set (non-empty).',
	missingMaxAmounts:
		'Signing refused: wallet policy is incomplete — Maximum Amounts is empty.',
	missingAllowedDestinations:
		'Signing refused: wallet policy is incomplete — Allowed Destinations is empty.',
} as const;

export type WhyCode = keyof typeof WHY;

export function isBlankList(value: unknown): boolean {
	if (value === undefined || value === null) return true;
	if (typeof value !== 'string') return false;
	return (
		value
			.split(/[\n,]/)
			.map((line) => line.trim())
			.filter(Boolean).length === 0
	);
}

/**
 * Emptiness B — missing minimum bounds.
 * No policy when maxAmounts is blank OR allowedDestinations is blank.
 */
export function isNoPolicyB(fields: PolicyFields): boolean {
	return isBlankList(fields.maxAmounts) || isBlankList(fields.allowedDestinations);
}

/**
 * Which *why* applies under emptiness B.
 * Prefer the combined message when both bounds are missing; otherwise the specific field.
 */
export function whyNoPolicyB(fields: PolicyFields): string | null {
	const missingAmounts = isBlankList(fields.maxAmounts);
	const missingDestinations = isBlankList(fields.allowedDestinations);
	if (!missingAmounts && !missingDestinations) return null;
	if (missingAmounts && missingDestinations) return WHY.noPolicyB;
	if (missingAmounts) return WHY.missingMaxAmounts;
	return WHY.missingAllowedDestinations;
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
 * Evaluate product refuse + canonical why in one call (ready for Signer wire in Lote 2).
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
