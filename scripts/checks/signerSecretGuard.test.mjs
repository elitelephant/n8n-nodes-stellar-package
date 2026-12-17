/**
 * The Signer keeps its wallet-secret output guard on every exit that returns
 * execution data (success items and Continue On Fail error items).
 * Reads the source file, so it lives here and not in test/ (no file reads there).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN_CALL_SITES = 8;

export function countGuardCalls(source) {
	return (source.match(/assertNoSecretLeak\(/g) ?? []).length;
}

test('Signer source calls the secret output guard on its return paths', () => {
	const source = readFileSync(join(root, 'nodes', 'StellarSigner', 'StellarSigner.node.ts'), 'utf8');
	const calls = countGuardCalls(source);
	assert.ok(
		calls >= MIN_CALL_SITES,
		`expected at least ${MIN_CALL_SITES} assertNoSecretLeak( occurrences, found ${calls}`,
	);
});
