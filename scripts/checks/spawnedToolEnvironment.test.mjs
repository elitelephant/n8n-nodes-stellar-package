/**
 * Lint and scanner checks start their child from one helper that drops the
 * test-runner environment. vitest sets NODE_ENV=test, and with it the
 * package's `eslint .` reports more errors than a clean run; a check that
 * spawned lint from inside a runner would fail for the wrong reason.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { packagePath } from '../lib/packageFiles.mjs';
import { cleanEnv, runTool } from '../lib/spawnTool.mjs';

const RUNNER_VARIABLES = ['NODE_ENV', 'VITEST', 'VITEST_WORKER_ID', 'VITEST_POOL_ID', 'TEST', 'MODE'];

test('the spawn helper drops the test-runner variables and keeps the rest', () => {
	const parent = { PATH: '/usr/bin', HOME: '/home/x', KEEP_ME: '1' };
	for (const name of RUNNER_VARIABLES) parent[name] = 'test';
	const child = cleanEnv(parent);
	for (const name of RUNNER_VARIABLES) assert.equal(child[name], undefined, `${name} reached the child`);
	assert.equal(child.PATH, '/usr/bin');
	assert.equal(child.KEEP_ME, '1');
});

function lintErrorCount(parentEnv) {
	const run = runTool(process.execPath, [packagePath('node_modules/eslint/bin/eslint.js'), '.', '--format', 'json'], {
		cwd: packagePath('.'),
		parentEnv,
		timeout: 150_000,
	});
	let results;
	try {
		results = JSON.parse(run.stdout);
	} catch {
		assert.fail(`eslint gave no JSON (exit ${run.status}): ${(run.stderr || '').slice(0, 200)}`);
	}
	return results.reduce((sum, file) => sum + file.messages.filter((m) => m.severity === 2).length, 0);
}

test('the lint error count is the same from a parent with and without NODE_ENV=test', () => {
	const withoutRunner = { ...process.env };
	for (const name of RUNNER_VARIABLES) delete withoutRunner[name];
	const underRunner = { ...withoutRunner, NODE_ENV: 'test', VITEST: 'true' };
	assert.equal(lintErrorCount(underRunner), lintErrorCount(withoutRunner));
});
