/**
 * Setup file of vitest.dist.config.mjs. Stops the dist pass when Node itself
 * is asked to load a file from the source folders (nodes/, transport/,
 * credentials/), for example through an import that the config's resolver
 * did not see. Together with the resolver's own check this makes sure the
 * dist pass never runs a test against the TypeScript sources.
 */
import { registerHooks } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIRS = new Set(['nodes', 'transport', 'credentials']);
const FLAG = Symbol.for('stellar.distPass.guardInstalled');

function isSourceFile(path) {
	const rel = relative(root, path);
	if (rel === '' || rel.startsWith('..')) return false;
	return SOURCE_DIRS.has(rel.split(sep)[0]);
}

function refuseSource(url) {
	if (!url?.startsWith('file:')) return;
	const path = fileURLToPath(url);
	if (isSourceFile(path)) {
		throw new Error(`dist pass: a test loaded the source file ${relative(root, path)} instead of dist/`);
	}
}

if (!globalThis[FLAG]) {
	globalThis[FLAG] = true;
	registerHooks({
		resolve(specifier, context, nextResolve) {
			// A source module that is already running asks for its own imports
			// here, even when its own load did not pass through this hook.
			refuseSource(context.parentURL);
			const result = nextResolve(specifier, context);
			refuseSource(result.url);
			return result;
		},
	});
}
