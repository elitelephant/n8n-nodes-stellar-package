/**
 * The node types this package registers, read from package.json `n8n.nodes`
 * and the compiled files, against the saved-workflow migration map.
 *
 * n8n finds a saved node by `<package>.<description.name>`, and it loads each
 * listed file by taking the class name from the file name. A type that stops
 * being registered breaks every workflow saved with it, unless the migration
 * (scripts/migrate-trigger-type.mjs) maps it to a registered type.
 */
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { test } from 'node:test';

import { packageJson, registeredNodes } from '../lib/packageFiles.mjs';
import { NODE_TYPE_RENAMES } from '../lib/workflowMigrations.mjs';

const qualified = (name) => `${packageJson().name}.${name}`;

test('the package registers exactly the Stellar, Stellar Signer and Stellar Trigger types', () => {
	const names = registeredNodes()
		.map((node) => node.name)
		.sort();
	assert.deepEqual(names, ['stellar', 'stellarInboundTrigger', 'stellarSigner']);
});

test('the old Trigger type is not registered and the migration maps it to the registered one', () => {
	const registered = new Set(registeredNodes().map((node) => qualified(node.name)));
	const old = qualified('stellarTrigger');
	assert.ok(!registered.has(old), `${old} is registered; no hidden alias is shipped`);
	const rename = NODE_TYPE_RENAMES.find((r) => r.from === old);
	assert.ok(rename, `the migration has no rule for ${old}`);
	assert.ok(registered.has(rename.to), `the migration maps ${old} to ${rename.to}, which is not registered`);
	for (const r of NODE_TYPE_RENAMES) {
		assert.ok(!registered.has(r.from), `a migrated type is still registered: ${r.from}`);
		assert.ok(registered.has(r.to), `a migration target is not registered: ${r.to}`);
	}
});

test('display names are unique', () => {
	const displayNames = registeredNodes().map((node) => node.displayName);
	assert.equal(new Set(displayNames).size, displayNames.length, `display names: ${displayNames.join(', ')}`);
});

test('the Trigger keeps the display name "Stellar Trigger" and is not usable as a tool', () => {
	const trigger = registeredNodes().find((node) => node.name === 'stellarInboundTrigger');
	assert.ok(trigger, 'stellarInboundTrigger is not registered');
	assert.equal(trigger.displayName, 'Stellar Trigger');
	assert.notEqual(trigger.usableAsTool, true);
});

test('each node file is named after its type and exports the class n8n loads from that name', () => {
	for (const node of registeredNodes()) {
		const fileBase = basename(node.file).replace(/\.node\.js$/, '');
		const expected = node.name.charAt(0).toUpperCase() + node.name.slice(1);
		assert.equal(fileBase, expected, `${node.file} registers type ${node.name}`);
		assert.equal(node.exportName, fileBase, `${node.file} exports ${node.exportName}`);
	}
});
