import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
	PRODUCT_EMPTINESS,
	PRODUCT_REFUSE_SCOPE,
	WHY,
	evaluatePolicyGuard,
	isNoPolicyB,
	shouldRefuse,
	whyNoPolicyB,
	type PolicyFields,
} from '../nodes/StellarSigner/policyGuard';

type FixtureFile = {
	decided?: { q1?: string; refuseScope?: string; emptiness?: string };
	cases: Array<{
		id: string;
		fields: PolicyFields;
		expectNoPolicy: { B: boolean };
		expectRefuseAlways: { B: boolean };
		expectRefuseAsToolOnlyWhenTool: { B: boolean };
		expectRefuseAsToolOnlyWhenHuman: { B: boolean };
		expectProductWhy: string | null;
	}>;
};

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/policy-cases.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile;

describe('policyGuard (product 1D+B)', () => {
	it('locks product emptiness B and refuse scope always', () => {
		expect(PRODUCT_EMPTINESS).toBe('B');
		expect(PRODUCT_REFUSE_SCOPE).toBe('always');
		expect(fixture.decided?.emptiness).toBe('B');
		expect(fixture.decided?.refuseScope).toBe('always');
		expect(fixture.decided?.q1).toBe('1D');
	});

	it('exposes stable English why messages', () => {
		expect(WHY.noPolicyB).toMatch(/Maximum Amounts, Allowed Destinations, and Maximum Fee/);
		expect(WHY.missingMaxAmounts).toMatch(/Maximum Amounts is empty/);
		expect(WHY.missingAllowedDestinations).toMatch(/Allowed Destinations is empty/);
		expect(WHY.missingMaxFee).toMatch(/Maximum Fee must be a positive/);
	});

	for (const testCase of fixture.cases) {
		describe(testCase.id, () => {
			it(`isNoPolicyB → ${String(testCase.expectNoPolicy.B)}`, () => {
				expect(isNoPolicyB(testCase.fields)).toBe(testCase.expectNoPolicy.B);
			});

			it('shouldRefuse always ignores asTool when B says no policy', () => {
				expect(
					shouldRefuse({
						fields: testCase.fields,
						asTool: false,
						scope: 'always',
					}),
				).toBe(testCase.expectRefuseAlways.B);
				expect(
					shouldRefuse({
						fields: testCase.fields,
						asTool: true,
						scope: 'always',
					}),
				).toBe(testCase.expectRefuseAlways.B);
				// Product default scope is always
				expect(shouldRefuse({ fields: testCase.fields, asTool: false })).toBe(
					testCase.expectRefuseAlways.B,
				);
			});

			it('shouldRefuse as-tool-only contrasts with always (SOW-literal)', () => {
				expect(
					shouldRefuse({
						fields: testCase.fields,
						asTool: true,
						scope: 'as-tool-only',
					}),
				).toBe(testCase.expectRefuseAsToolOnlyWhenTool.B);
				expect(
					shouldRefuse({
						fields: testCase.fields,
						asTool: false,
						scope: 'as-tool-only',
					}),
				).toBe(testCase.expectRefuseAsToolOnlyWhenHuman.B);
			});

			it('why + evaluatePolicyGuard match product fixtures', () => {
				expect(whyNoPolicyB(testCase.fields)).toBe(testCase.expectProductWhy);
				const evaluated = evaluatePolicyGuard({ fields: testCase.fields });
				expect(evaluated.refuse).toBe(testCase.expectRefuseAlways.B);
				expect(evaluated.why).toBe(testCase.expectProductWhy);
			});
		});
	}
});
