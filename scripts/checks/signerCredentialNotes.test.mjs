/**
 * Signer credentials in the packed docs: the README tells a user who updates
 * from 0.0.4 which credential each Signer operation uses, and what to check
 * after pasting or importing a workflow into another n8n; COMPLIANCE.md no
 * longer tells the reader to expect a scanner error for the Signer; the
 * package sources (every Signer version included) switch no lint rule off.
 * Reads files, so it lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { packagePath, packedFiles } from '../lib/packageFiles.mjs';

const read = (rel) => readFileSync(packagePath(rel), 'utf8');

/** Paragraphs and list items, each as one block of text. */
function blocks(text) {
	return text.split(/\n\s*\n|\n(?=\s*[-*] )/).map((b) => b.trim());
}

function signerUpgradeNote() {
	return blocks(read('README.md')).find(
		(b) => /0\.0\.4/.test(b) && /Signer/.test(b) && /credential/i.test(b) && /upgrade|update|→/i.test(b),
	);
}

test('README and COMPLIANCE.md are in the packed files', () => {
	const files = packedFiles();
	assert.ok(files.includes('README.md'), 'README.md is not packed');
	assert.ok(files.includes('COMPLIANCE.md'), 'COMPLIANCE.md is not packed');
});

test('a README upgrade note says which credential each Signer operation uses after 0.0.4', () => {
	const note = signerUpgradeNote();
	assert.ok(note, 'no README note names 0.0.4, the Signer and its credentials');
	assert.match(note, /stellarWalletApi|wallet credential/i, 'the note does not name the wallet credential');
	assert.match(note, /stellarApi\b|API credential/, 'the note does not name the Stellar API credential');
	assert.match(note, /Submit to Horizon|toggle/i, 'the note does not cover Sign with the Submit to Horizon toggle');
	assert.match(note, /\bSubmit\b[^.]*(only|just)[^.]*(stellarApi\b|API credential)/i, 'the note does not say Submit uses only the API credential');
});

test('the README says what to check after pasting or importing a Signer into another n8n', () => {
	const note = blocks(read('README.md')).find(
		(b) => /past(e|ing)/i.test(b) && /import/i.test(b) && /Signer/.test(b) && /credential/i.test(b),
	);
	assert.ok(note, 'no README note on pasting or importing a Signer');
	assert.match(note, /newest/i, 'the note does not say n8n picks the newest credential');
	assert.match(note, /check/i, 'the note does not tell the user to check the credential');
});

test('COMPLIANCE.md does not tell the reader to expect a Signer scanner error', () => {
	const text = read('COMPLIANCE.md');
	for (const b of blocks(text).filter((x) => /Signer/.test(x) && /single-credential-per-node/.test(x))) {
		assert.doesNotMatch(b, /may (still )?(flag|report)|\bexpected\b|\buses `?eslint-disable/i, `still expects a scanner error: ${b.slice(0, 200)}`);
	}
});

test('no source file of the package switches a lint rule off', () => {
	// Every TypeScript file under nodes/ and credentials/ (each Signer version included).
	const files = ['nodes', 'credentials'].flatMap((dir) =>
		readdirSync(packagePath(dir), { recursive: true })
			.map(String)
			.filter((rel) => rel.endsWith('.ts'))
			.map((rel) => `${dir}/${rel}`),
	);
	assert.ok(files.includes('nodes/StellarSigner/v2/StellarSignerV2.node.ts'), 'Signer v2 source not found');
	for (const rel of files) {
		assert.doesNotMatch(read(rel), /eslint-disable/, `${rel} switches a lint rule off`);
	}
});
