/**
 * Spike matrix for “no policy” emptiness rules (A/B/C) and refuse scope.
 *
 * Product lock (2026-12-10, Santiago «Confirmo» emptiness B + «Vamos por 1D»):
 * - Emptiness **B** = product definition (also in nodes/StellarSigner/policyGuard.ts).
 * - Refuse scope **always** (1D).
 *
 * A and C stay here for contrast only; do not use them as product defaults.
 */

import {
	PRODUCT_EMPTINESS,
	PRODUCT_REFUSE_SCOPE,
	isBlankList,
	isNoPolicyB,
	shouldRefuse as productShouldRefuse,
	type PolicyFields,
	type RefuseScope,
} from '../../nodes/StellarSigner/policyGuard';

export type NoPolicyDefinition = 'A' | 'B' | 'C';

export type { PolicyFields, RefuseScope };
export type PolicyCaseFields = PolicyFields;

/** Product emptiness (decided): B. */
export const DECIDED_EMPTINESS: NoPolicyDefinition = PRODUCT_EMPTINESS;

/** Product refuse scope (decided): always (1D). */
export const DECIDED_REFUSE_SCOPE: RefuseScope = PRODUCT_REFUSE_SCOPE;

export { isBlankList, isNoPolicyB, PRODUCT_EMPTINESS, PRODUCT_REFUSE_SCOPE };

function feeIsUnlimited(value: unknown): boolean {
	if (value === undefined || value === null || value === '') return true;
	const n = typeof value === 'number' ? value : Number(value);
	return Number.isFinite(n) && n === 0;
}

/** A — contrast only: no effective limits (all bound fields empty / unlimited). */
export function isNoPolicyA(fields: PolicyCaseFields): boolean {
	return (
		isBlankList(fields.allowedOperations) &&
		isBlankList(fields.maxAmounts) &&
		isBlankList(fields.allowedAssets) &&
		isBlankList(fields.allowedDestinations) &&
		feeIsUnlimited(fields.maxFee) &&
		fields.allowMessageSigning !== true
	);
}

/** C — contrast only: explicit Policy enabled flag must be true. */
export function isNoPolicyC(fields: PolicyCaseFields): boolean {
	return fields.policyEnabled !== true;
}

export function isNoPolicy(definition: NoPolicyDefinition, fields: PolicyCaseFields): boolean {
	switch (definition) {
		case 'A':
			return isNoPolicyA(fields);
		case 'B':
			return isNoPolicyB(fields);
		case 'C':
			return isNoPolicyC(fields);
		default: {
			const _exhaustive: never = definition;
			return _exhaustive;
		}
	}
}

/**
 * Matrix shouldRefuse: emptiness letter + scope.
 * Product path uses definition B + DECIDED_REFUSE_SCOPE via policyGuard when callers omit both.
 */
export function shouldRefuse(args: {
	definition?: NoPolicyDefinition;
	fields: PolicyCaseFields;
	asTool: boolean;
	scope?: RefuseScope;
}): boolean {
	const definition = args.definition ?? DECIDED_EMPTINESS;
	const scope = args.scope ?? DECIDED_REFUSE_SCOPE;
	if (definition === 'B') {
		return productShouldRefuse({ fields: args.fields, asTool: args.asTool, scope });
	}
	if (!isNoPolicy(definition, args.fields)) return false;
	if (scope === 'always') return true;
	return args.asTool;
}
