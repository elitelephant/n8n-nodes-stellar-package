/**
 * The README (always in the npm tarball) must tell a user who updates from
 * 0.0.4 that the Trigger type changed, how to migrate saved workflows while
 * keeping each node id, and not to repair by delete and re-add or paste.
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

test('the note gives the migration step that keeps the node id', () => {
	const note = triggerUpgradeNote() ?? '';
	assert.match(note, /migrate-trigger-type/, 'the note does not name the migration command');
	assert.match(note, /keep\w*\s+(each|the)\s+node(\s+id|'s id)|same node id/i, 'the note does not say the node id is kept');
	assert.ok(existsSync(packagePath('scripts/migrate-trigger-type.mjs')), 'the migration script named by the note is missing');
});

test('the note warns against delete and re-add or paste, and names the symptom', () => {
	const note = triggerUpgradeNote() ?? '';
	assert.match(note, /delet\w*[^.]*re-?add|re-?add[^.]*delet/i, 'no warning against delete and re-add');
	assert.match(note, /past(e|ing)/i, 'no warning against paste');
	assert.match(note, /not currently installed|"\?"|`\?`/i, 'the note does not name the "?" node symptom');
});

test('the README does not promise the 0.0.4 cursor survives without the node id', () => {
	const sentences = readme()
		.split(/(?<=\.)\s+/)
		.filter((s) => /0\.0\.4/.test(s) && /paymentCursor/.test(s));
	assert.ok(sentences.length > 0, 'no README sentence about the 0.0.4 cursor');
	for (const s of sentences) assert.match(s, /node id/i, `sentence without the node-id condition: ${s}`);
});
