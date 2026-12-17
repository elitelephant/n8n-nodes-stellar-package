/**
 * The list of files `npm pack` would ship. Runs `npm pack --dry-run`, so it
 * lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { packedFiles } from '../lib/packageFiles.mjs';

test('the packed file list is not empty and includes README.md', () => {
	const files = packedFiles();
	assert.ok(files.length > 5, `packed ${files.length} files`);
	assert.ok(files.includes('README.md'), 'README.md is not in the packed list');
});
