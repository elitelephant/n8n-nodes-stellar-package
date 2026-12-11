import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
	DECIDED_EMPTINESS,
	DECIDED_REFUSE_SCOPE,
	isNoPolicy,
	shouldRefuse,
	type NoPolicyDefinition,
	type PolicyCaseFields,
} from './helpers/noPolicyMatrix';

type FixtureFile = {
	decided?: { q1?: string; refuseScope?: string; emptiness?: string };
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

describe('no-policy matrix (spike; product 1D+B; A/C contrast)', () => {
	it('records decided refuse scope always (1D) and emptiness B', () => {
		expect(DECIDED_REFUSE_SCOPE).toBe('always');
		expect(DECIDED_EMPTINESS).toBe('B');
		expect(fixture.decided?.q1).toBe('1D');
		expect(fixture.decided?.refuseScope).toBe('always');
		expect(fixture.decided?.emptiness).toBe('B');
	});

	it('loads parameterized fixtures', () => {
		expect(fixture.cases.length).toBeGreaterThanOrEqual(5);
	});

	for (const testCase of fixture.cases) {
		describe(testCase.id, () => {
			for (const definition of definitions) {
				const role = definition === 'B' ? 'product' : 'contrast';

				it(`${role} emptiness ${definition} → ${String(testCase.expectNoPolicy[definition])}`, () => {
					expect(isNoPolicy(definition, testCase.fields)).toBe(
						testCase.expectNoPolicy[definition],
					);
				});

				it(`1D always refuse ${definition} → ${String(testCase.expectRefuseAlways[definition])}`, () => {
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
		expect(DECIDED_EMPTINESS).not.toBe('A');
		expect(DECIDED_EMPTINESS).not.toBe('C');
	});
});
