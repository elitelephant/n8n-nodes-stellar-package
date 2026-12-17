/**
 * The mutation job's own logic: spec validation, the dry run that finds
 * stale entries, and the comparison with the accepted survivors.
 * Works on a throwaway folder; never touches the package sources.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { dryRun, loadSpec, locate } from '../mutate.mjs';
import { compare } from '../mutsum.mjs';

function withTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), 'mutation-tool-check-'));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test('locate counts occurrences and gives the 1-based line of the first', () => {
	assert.deepEqual(locate('a\nb\nguard()\n', 'guard()'), { count: 1, line: 3 });
	assert.deepEqual(locate('x', 'guard()'), { count: 0, line: null });
	assert.equal(locate('guard() guard()', 'guard()').count, 2);
});

test('dry run marks entries whose text is missing or repeated as stale', () => {
	withTempDir((dir) => {
		mkdirSync(join(dir, 'src'));
		writeFileSync(join(dir, 'src', 'a.ts'), 'if (x > limit) {\n}\nok();\nok();\n');
		const rows = dryRun(dir, [
			{ id: 'A', cat: 'once', file: 'src/a.ts', find: 'if (x > limit) {', replace: 'if (false) {' },
			{ id: 'B', cat: 'twice', file: 'src/a.ts', find: 'ok();', replace: '' },
			{ id: 'C', cat: 'gone', file: 'src/a.ts', find: 'removed();', replace: '' },
			{ id: 'D', cat: 'no file', file: 'src/missing.ts', find: 'x', replace: 'y' },
		]);
		assert.deepEqual(
			rows.map((r) => [r.id, r.ok === true, r.error ?? null]),
			[
				['A', true, null],
				['B', false, 'find occurs 2 times'],
				['C', false, 'find occurs 0 times'],
				['D', false, 'file missing'],
			],
		);
	});
});

test('spec loader refuses duplicate ids and no-op replacements', () => {
	withTempDir((dir) => {
		const spec = join(dir, 'spec.json');
		const entry = { id: 'A', cat: 'c', file: 'f.ts', find: 'x', replace: 'y' };
		writeFileSync(spec, JSON.stringify([entry, entry]));
		assert.throws(() => loadSpec(spec), /duplicate id A/);
		writeFileSync(spec, JSON.stringify([{ ...entry, replace: 'x' }]));
		assert.throws(() => loadSpec(spec), /replaces text with itself/);
	});
});

test('comparison fails on a new survivor, a stale entry or a missing run', () => {
	const baseline = { acceptedSurvivors: [{ id: 'S1', reason: 'same refusal' }] };
	const specIds = ['K1', 'S1', 'N1'];
	const clean = compare({
		results: [
			{ id: 'K1', caught: true },
			{ id: 'S1', caught: false },
			{ id: 'N1', caught: true },
		],
		baseline,
		specIds,
	});
	assert.equal(clean.ok, true);

	const newSurvivor = compare({
		results: [
			{ id: 'K1', caught: true },
			{ id: 'S1', caught: false },
			{ id: 'N1', caught: false },
		],
		baseline,
		specIds,
	});
	assert.equal(newSurvivor.ok, false);
	assert.deepEqual(newSurvivor.unexpected.map((r) => r.id), ['N1']);

	const stale = compare({
		results: [
			{ id: 'K1', caught: true },
			{ id: 'S1', caught: false },
			{ id: 'N1', error: 'find occurs 0 times' },
		],
		baseline,
		specIds,
	});
	assert.equal(stale.ok, false);

	const missing = compare({ results: [{ id: 'K1', caught: true }], baseline, specIds });
	assert.equal(missing.ok, false);
	assert.deepEqual(missing.notRun, ['S1', 'N1']);
	assert.equal(compare({ results: [{ id: 'K1', caught: true }], baseline, specIds, partial: true }).ok, true);

	const shrink = compare({
		results: [
			{ id: 'K1', caught: true },
			{ id: 'S1', caught: true },
			{ id: 'N1', caught: true },
		],
		baseline,
		specIds,
	});
	assert.equal(shrink.ok, true);
	assert.deepEqual(shrink.nowCaught.map((r) => r.id), ['S1']);
});
