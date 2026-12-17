/**
 * The packed docs describe what the nodes do now:
 * - in error-output mode, read the reason from `error` and `details`; other top-level fields
 *   of an error item come from the input item (n8n copies them in);
 * - Build sets minTime at least 60 seconds before now and moves it back by a
 *   random amount (no packed doc still says "about 60 seconds before now");
 * - items from a manual Trigger run carry `testEvent: true`;
 * - a Signer batch stops after an item that did not use its sequence number and
 *   names the first unpaid index.
 * Reads files and runs npm pack, so it lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { packagePath, packedFiles } from '../lib/packageFiles.mjs';

const read = (rel) => readFileSync(packagePath(rel), 'utf8');
const packed = packedFiles();
const packedDocs = packed.filter((file) => file.endsWith('.md'));

test('README and AGENTS.md are in the packed files', () => {
	for (const file of ['README.md', 'AGENTS.md']) {
		assert.ok(packed.includes(file), `${file} is not packed`);
	}
});

test('README and AGENTS.md say to read error and details in error-output mode and why', () => {
	for (const file of ['README.md', 'AGENTS.md']) {
		const text = read(file);
		assert.match(text, /error output[^.]*`error`[^.]*`details`/i, `${file}: no note to read error and details in error-output mode`);
		assert.match(text, /copies the input item's fields into (each )?error items?/i, `${file}: no note that n8n copies the input item's fields`);
	}
});

test('no packed doc says Build sets minTime about 60 seconds before now', () => {
	const stale = packedDocs.filter((file) => /minTime`? about 60 seconds before now/.test(read(file)));
	assert.deepEqual(stale, []);
});

test('README says Build moves minTime back by a random amount', () => {
	const text = read('README.md');
	assert.match(text, /`minTime` at least 60 seconds before now/);
	assert.match(text, /random amount/);
});

test('README documents the testEvent marker on manual Trigger items', () => {
	assert.match(read('README.md'), /`testEvent: true`/);
});

test('README documents the batch stop and the first unpaid index', () => {
	const text = read('README.md');
	assert.match(text, /first unpaid index/);
	assert.match(text, /batch_aborted_seq_gap/);
});
