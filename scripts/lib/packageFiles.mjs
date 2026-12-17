/**
 * File-level access to this package for scripts/checks/*.test.mjs: paths,
 * package.json and the build output. Tests under test/ never read files;
 * checks that do (packed docs, dist/, lint, scanner) use this module.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Thrown when a precondition is missing (no build, no node_modules), not a package failure. */
export class MissingPrecondition extends Error {
	constructor(reason) {
		super(`precondition missing: ${reason}`);
		this.name = 'MissingPrecondition';
	}
}

export function packagePath(...parts) {
	return join(PACKAGE_ROOT, ...parts);
}

export function packageJson() {
	return JSON.parse(readFileSync(packagePath('package.json'), 'utf8'));
}

export function requireBuilt(rel) {
	if (!existsSync(packagePath(rel))) {
		throw new MissingPrecondition(`${rel} is missing (run npm ci && npm run build)`);
	}
}

/** Load a compiled file of the package the way n8n does (CommonJS require). */
export function requireCompiled(rel) {
	requireBuilt(rel);
	return createRequire(packagePath('package.json'))(packagePath(rel));
}
