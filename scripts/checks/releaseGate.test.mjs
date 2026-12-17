/**
 * The release gate stays green and honest: no lint-disable comment in the
 * shipped sources, no credential Test that touches n8n's request helper, lint
 * through n8n's own CLI in CI, and no sentence in the docs that tells the
 * reader a gate passes without a CI run to show for it.
 * Reads files, so it lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { filesUnder, packagePath } from '../lib/packageFiles.mjs';

const read = (rel) => readFileSync(packagePath(rel), 'utf8');

const SHIPPED_SOURCE_FOLDERS = ['nodes', 'credentials', 'transport'];

function shippedSources() {
	return [...SHIPPED_SOURCE_FOLDERS.flatMap((dir) => filesUnder(dir, ['.ts'])), ...filesUnder('bundled', ['.ts'])];
}

test('no shipped source switches a lint rule off', () => {
	const hits = [];
	for (const file of shippedSources()) {
		read(file)
			.split('\n')
			.forEach((line, i) => {
				if (/eslint-disable/.test(line)) hits.push(`${file}:${i + 1}`);
			});
	}
	assert.deepEqual(hits, [], `lint-disable comments: ${hits.join(', ')}`);
});

test('no credential file calls n8n\'s request helper', () => {
	const hits = [];
	for (const file of filesUnder('credentials', ['.ts'])) {
		read(file)
			.split('\n')
			.forEach((line, i) => {
				if (!/^\s*(\/\/|\*|\/\*)/.test(line) && /\.request\b|\brequest\s*\(/.test(line)) {
					hits.push(`${file}:${i + 1}: ${line.trim()}`);
				}
			});
	}
	assert.deepEqual(hits, [], `credential code reaches for .request: ${hits.join(' | ')}`);
});

test('the Wallet credential function Test does not reach for this.helpers', () => {
	const source = read('credentials/horizonCredentialTest.ts');
	const code = source
		.split('\n')
		.filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
		.join('\n');
	assert.doesNotMatch(code, /\bhelpers\b/, 'the credential Test code mentions helpers');
	assert.doesNotMatch(code, /\bthis\./, 'the credential Test code reads this');
});

test('the gate lints with n8n\'s own CLI as well as with eslint, and CI runs the gate', () => {
	const pkg = read('package.json');
	assert.match(pkg, /"lint:n8n"\s*:\s*"n8n-node lint"/, 'package.json has no lint:n8n script');
	const ci = JSON.parse(pkg).scripts.ci;
	assert.match(ci, /npm run lint\b(?!:)/, 'npm run ci does not run eslint');
	assert.match(ci, /npm run lint:n8n/, 'npm run ci does not run n8n-node lint');
	assert.match(read('.github/workflows/ci.yml'), /run:\s*npm run ci\b/, 'ci.yml does not run npm run ci');
	assert.match(read('.github/workflows/publish.yml'), /npm run ci\b/, 'publish.yml does not run npm run ci');
});

test('COMPLIANCE.md does not call scanner errors acceptable', () => {
	const hits = read('COMPLIANCE.md')
		.split('\n')
		.map((line, i) => ({ line, n: i + 1 }))
		.filter(({ line }) => /may still (report|flag)|expected under Cloud eligibility/i.test(line));
	assert.deepEqual(
		hits.map((h) => `COMPLIANCE.md:${h.n}`),
		[],
		'COMPLIANCE.md tells the reader to expect a scanner error',
	);
});

/** "both passes" and "two passes" name the scanner's source and published passes, not a result. */
const PASS_AS_NOUN = /\b(both|two|each|the|source|published|second|first) passes\b/gi;
const GATE_WORDS = /\b(passes|passed|passing|green)\b|0 findings|0 errors|zero (findings|errors)/i;
const GATE_SUBJECT = /\b(lint|linter|scanner|scan|suite|tests?|npm run ci|CI|gate)\b/i;
const RUN_LINK = /actions\/runs\/\d+/;

test('no line in README.md or EVIDENCE.md says a gate passes without a linked CI run', () => {
	const hits = [];
	for (const file of ['README.md', 'EVIDENCE.md']) {
		read(file)
			.split('\n')
			.forEach((line, i) => {
				const claim = line.replace(PASS_AS_NOUN, '');
				if (GATE_WORDS.test(claim) && GATE_SUBJECT.test(claim) && !RUN_LINK.test(line)) {
					hits.push(`${file}:${i + 1}: ${line.slice(0, 120)}`);
				}
			});
	}
	assert.deepEqual(hits, [], `unlinked gate claims:\n${hits.join('\n')}`);
});
