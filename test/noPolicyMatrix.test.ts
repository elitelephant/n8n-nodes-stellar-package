import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
	DECIDED_POLICY_DEFINITION,
	DECIDED_REFUSE_SCOPE,
	isNoPolicy,
	shouldRefuse,
	type NoPolicyDefinition,
	type PolicyCaseFields,
} from './helpers/noPolicyMatrix';

type FixtureFile = {
	decided?: { refuseScope?: string; policyDefinition?: string };
	cases: Array<{
		id: string;
		fields: PolicyCaseFields;
		expectNoPolicy: Record<NoPolicyDefinition, boolean>;
		expectRefuseAlways: Record<NoPolicyDefinition, boolean>;
		expectRefuseAsToolOnlyWhenTool: Record<NoPolicyDefinition, boolean>;
		expectRefuseAsToolOnlyWhenHuman: Record<NoPolicyDefinition, boolean>;
	}>;
};

const fixturePath = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/policy-cases.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile;

const definitions: NoPolicyDefinition[] = ['A', 'B', 'C'];
const contrastOnly: NoPolicyDefinition[] = ['A', 'C'];

describe('no-policy matrix (product incomplete-policy; A/C contrast)', () => {
	it('records decided refuse scope always and product definition B', () => {
		expect(DECIDED_REFUSE_SCOPE).toBe('always');
		expect(DECIDED_POLICY_DEFINITION).toBe('B');
		expect(fixture.decided?.refuseScope).toBe('always');
		expect(fixture.decided?.policyDefinition).toBe('B');
	});

	it('loads parameterized fixtures', () => {
		expect(fixture.cases.length).toBeGreaterThanOrEqual(5);
	});

	for (const testCase of fixture.cases) {
		describe(testCase.id, () => {
			for (const definition of definitions) {
				const role = definition === 'B' ? 'product' : 'contrast';

				it(`${role} definition ${definition} → ${String(testCase.expectNoPolicy[definition])}`, () => {
					expect(isNoPolicy(definition, testCase.fields)).toBe(
						testCase.expectNoPolicy[definition],
					);
				});

				it(`always-refuse ${definition} → ${String(testCase.expectRefuseAlways[definition])}`, () => {
					expect(
						shouldRefuse({
							definition,
							fields: testCase.fields,
							asTool: false,
							scope: 'always',
						}),
					).toBe(testCase.expectRefuseAlways[definition]);
					expect(
						shouldRefuse({
							definition,
							fields: testCase.fields,
							asTool: true,
							scope: 'always',
						}),
					).toBe(testCase.expectRefuseAlways[definition]);
				});

				it(`SOW-literal as-tool ${definition} tool/human`, () => {
					expect(
						shouldRefuse({
							definition,
							fields: testCase.fields,
							asTool: true,
							scope: 'as-tool-only',
						}),
					).toBe(testCase.expectRefuseAsToolOnlyWhenTool[definition]);
					expect(
						shouldRefuse({
							definition,
							fields: testCase.fields,
							asTool: false,
							scope: 'as-tool-only',
						}),
					).toBe(testCase.expectRefuseAsToolOnlyWhenHuman[definition]);
				});
			}

			it('product default (omit definition) uses B + always', () => {
				expect(
					shouldRefuse({
						fields: testCase.fields,
						asTool: false,
					}),
				).toBe(testCase.expectRefuseAlways.B);
			});
		});
	}

	it('keeps A/C as contrast-only letters (not product defaults)', () => {
		expect(contrastOnly).toEqual(['A', 'C']);
		expect(DECIDED_POLICY_DEFINITION).not.toBe('A');
		expect(DECIDED_POLICY_DEFINITION).not.toBe('C');
	});
});
