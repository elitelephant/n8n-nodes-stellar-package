/**
 * File-level access to this package for scripts/checks/*.test.mjs: paths,
 * package.json and the build output. Tests under test/ never read files;
 * checks that do (packed docs, dist/, lint, scanner) use this module.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runTool } from './spawnTool.mjs';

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

/**
 * Node types the package registers: every class exported by the compiled
 * files listed in package.json `n8n.nodes`, with its description name,
 * display name, version, tool flag and credential names.
 */
export function registeredNodes() {
	const files = packageJson().n8n?.nodes ?? [];
	if (files.length === 0) throw new MissingPrecondition('package.json has no n8n.nodes');
	const found = [];
	for (const file of files) {
		const mod = requireCompiled(file);
		for (const [exportName, Cls] of Object.entries(mod)) {
			if (typeof Cls !== 'function') continue;
			let instance;
			try {
				instance = new Cls();
			} catch {
				continue;
			}
			const description = instance?.description;
			if (!description?.name) continue;
			found.push({
				file,
				exportName,
				name: description.name,
				displayName: description.displayName,
				version: description.version,
				usableAsTool: description.usableAsTool,
				credentials: (description.credentials ?? []).map((c) => c.name),
			});
		}
	}
	return found;
}

/** Paths `npm pack` would put in the tarball (dry run, no scripts, offline). */
export function packedFiles() {
	const run = runTool('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
		cwd: PACKAGE_ROOT,
		timeout: 90_000,
	});
	let parsed;
	try {
		parsed = JSON.parse(run.stdout);
	} catch {
		throw new MissingPrecondition(
			`npm pack --dry-run gave no JSON (exit ${run.status}): ${(run.stderr || '').slice(0, 200)}`,
		);
	}
	return parsed[0].files.map((file) => file.path);
}

/** Every file under a package folder (relative paths, sorted), skipping node_modules. */
export function filesUnder(rel, extensions) {
	const out = [];
	const walk = (dirRel) => {
		for (const entry of readdirSync(packagePath(dirRel), { withFileTypes: true })) {
			if (entry.name === 'node_modules') continue;
			const childRel = `${dirRel}/${entry.name}`;
			if (entry.isDirectory()) walk(childRel);
			else if (extensions.some((ext) => entry.name.endsWith(ext))) out.push(childRel);
		}
	};
	walk(rel);
	return out.sort();
}
