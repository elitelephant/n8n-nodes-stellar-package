/**
 * The README (always in the npm tarball) must tell a user who updates from
 * 0.0.4 that the Trigger type changed, how to migrate saved workflows while
 * keeping each node's name (n8n stores the poll position under it), and not to
 * repair by delete and re-add, paste or rename.
 * Reads files, so it lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { packagePath } from '../lib/packageFiles.mjs';

const readme = () => readFileSync(packagePath('README.md'), 'utf8');

/** Paragraphs and list items, each as one block of text. */
function blocks(text) {
	return text.split(/\n\s*\n|\n(?=\s*[-*] )/).map((b) => b.trim());
}

function triggerUpgradeNote() {
	return blocks(readme()).find(
		(b) => b.includes('`stellarTrigger`') && b.includes('`stellarInboundTrigger`'),
	);
}

test('one README note names the old and the new Trigger type', () => {
	assert.ok(triggerUpgradeNote(), 'no README paragraph names both `stellarTrigger` and `stellarInboundTrigger`');
});

test('the note gives the migration step that keeps the node name', () => {
	const note = triggerUpgradeNote() ?? '';
	assert.match(note, /migrate-trigger-type/, 'the note does not name the migration command');
	assert.match(note, /keep\w*\s+(each|the)\s+node(\s+name|'s name)|same node name/i, 'the note does not say the node name is kept');
	assert.match(note, /under the node's name|per workflow and node name/i, 'the note does not say n8n stores the position under the node name');
	assert.match(note, /rename/i, 'no warning against renaming the Trigger');
	assert.ok(existsSync(packagePath('scripts/migrate-trigger-type.mjs')), 'the migration script named by the note is missing');
});

test('the note warns against delete and re-add or paste, and names the symptom', () => {
	const note = triggerUpgradeNote() ?? '';
	assert.match(note, /delet\w*[^.]*re-?add|re-?add[^.]*delet/i, 'no warning against delete and re-add');
	assert.match(note, /past(e|ing)/i, 'no warning against paste');
	assert.match(note, /not currently installed|"\?"|`\?`/i, 'the note does not name the "?" node symptom');
});

test('the README does not promise the 0.0.4 cursor survives without the node name', () => {
	const sentences = readme()
		.split(/(?<=\.)\s+/)
		.filter((s) => /0\.0\.4/.test(s) && /paymentCursor/.test(s));
	assert.ok(sentences.length > 0, 'no README sentence about the 0.0.4 cursor');
	for (const s of sentences) assert.match(s, /node name/i, `sentence without the node-name condition: ${s}`);
});

// Get Payments and Get Account: workflows saved with 0.0.4 get another output
// after the update; the README must say so and give the migration step.

function readShapeUpgradeNote() {
	return blocks(readme()).find((b) => /0\.0\.4/.test(b) && /Get Payments/.test(b) && /Get Account/.test(b) && /_embedded/.test(b));
}

test('one README upgrade note says what Get Payments and Get Account return after the update from 0.0.4', () => {
	const note = readShapeUpgradeNote();
	assert.ok(note, 'no README paragraph names 0.0.4, Get Payments, Get Account and `_embedded`');
	assert.match(note, /one item per payment/i, 'the note does not say Get Payments now returns one item per payment');
	assert.match(note, /once per payment|runs? (\w+ )?(once )?for each payment|N times|as many times as/i, 'the note does not name the symptom (the next step runs per payment)');
	assert.match(note, /_links/, 'the note does not say what Get Account loses');
});

test('the note gives the migration step, what it changes and what it does not', () => {
	const note = readShapeUpgradeNote() ?? '';
	assert.match(note, /migrate-trigger-type/, 'the note does not name the migration command');
	assert.match(note, /Simplify/, 'the note does not say the migration turns Simplify off');
	assert.match(note, /\(0\.0\.4 shape\)/, 'the note does not name the step the migration adds');
	assert.match(note, /no payments?[^.]*no item|gives no item|no output item/i, 'the note does not state the input-with-no-payments limit');
	assert.match(note, /from 0\.0\.4 only|tested from 0\.0\.4/i, 'the note does not say the migration was tested from 0.0.4 only');
	assert.match(note, /typeVersion 3\)? are left alone/, 'the note does not say the migration leaves typeVersion 3 nodes alone');
});

test('the Get Payments description says how an M-address is read and when it stops', () => {
	const line = readme()
		.split('\n')
		.find((l) => /Get Payments/.test(l) && /M-address/.test(l));
	assert.ok(line, 'no README line describes Get Payments for an M-address');
	assert.match(line, /older pages|pages of 200/i, 'the line does not say older pages are read');
	assert.match(line, /20 pages/, 'the line does not name the 20-page cap');
	assert.match(line, /fails|error/i, 'the line does not say what happens at the cap');
});
