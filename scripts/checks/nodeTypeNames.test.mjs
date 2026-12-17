/**
 * Node types the package registers, read from package.json `n8n.nodes` and the
 * compiled files. Reads files and the build output, so it lives here and not
 * in test/.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { registeredNodes } from '../lib/packageFiles.mjs';

test('the Stellar and Stellar Signer node type names are registered', () => {
	const names = registeredNodes().map((node) => node.name);
	assert.ok(names.includes('stellar'), `registered names: ${names.join(', ')}`);
	assert.ok(names.includes('stellarSigner'), `registered names: ${names.join(', ')}`);
});

test('the Trigger node type is registered and uses the Stellar API credential', () => {
	const triggers = registeredNodes().filter((node) => /Trigger$/.test(node.name));
	assert.ok(triggers.length > 0, 'no registered node type ends in Trigger');
	for (const trigger of triggers) {
		assert.ok(
			trigger.credentials.includes('stellarApi'),
			`${trigger.name} lists credentials: ${trigger.credentials.join(', ')}`,
		);
	}
});
