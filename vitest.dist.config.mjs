// Runs the same test files as vitest.config.mjs, but against the compiled
// build in dist/ (the files that go into the npm tarball).
//
// Every import that resolves into the source folders nodes/, transport/ or
// credentials/ (relative or bare, from any depth) is redirected to the same
// path under dist/ with a .js extension. A module that would still load from
// the source tree stops the run, so a pass here cannot silently fall back to
// the TypeScript sources.
//
// Needs `npm run build` first.
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import baseConfig from './vitest.config.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const distRoot = join(root, 'dist');
const SOURCE_DIRS = ['nodes', 'transport', 'credentials'];
const SOURCE_EXT = /\.(ts|js|mjs|cjs)$/;

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripQuery(id) {
	const q = id.indexOf('?');
	const clean = q === -1 ? id : id.slice(0, q);
	return clean.startsWith('file:') ? fileURLToPath(clean) : clean;
}

/** Top-level source folder of an absolute path, or null when outside them. */
function sourceDirOf(absPath) {
	const rel = relative(root, absPath);
	if (rel.startsWith('..') || rel === '') return null;
	const top = rel.split(sep)[0];
	return SOURCE_DIRS.includes(top) ? top : null;
}

/** Map an absolute source path (with or without extension) to its compiled file. */
function toDist(absSourcePath) {
	const rel = relative(root, absSourcePath).replace(SOURCE_EXT, '');
	const candidates = [join(distRoot, `${rel}.js`), join(distRoot, rel, 'index.js')];
	return candidates.find((c) => existsSync(c)) ?? null;
}

function distOnly() {
	return {
		name: 'dist-only',
		enforce: 'pre',
		resolveId(source, importer) {
			if (!importer || source.startsWith('\0')) return null;
			const clean = stripQuery(source);
			if (!clean.startsWith('.') && !clean.startsWith('/')) return null;
			const abs = clean.startsWith('/') ? clean : resolve(dirname(stripQuery(importer)), clean);
			if (!sourceDirOf(abs)) return null;
			if (clean !== source) {
				this.error(
					`dist pass: "${source}" in ${relative(root, importer)} reads a source file as text; it has no compiled counterpart`,
				);
			}
			const mapped = toDist(abs);
			if (!mapped) {
				this.error(
					`dist pass: no compiled file for "${source}" imported by ${relative(root, importer)} (run npm run build)`,
				);
			}
			return mapped;
		},
		load(id) {
			const file = stripQuery(id);
			if (file.startsWith('\0') || !file.startsWith(root)) return null;
			if (sourceDirOf(file)) {
				this.error(`dist pass: a test loaded the source file ${relative(root, file)} instead of dist/`);
			}
			return null;
		},
	};
}

export default {
	...baseConfig,
	plugins: [distOnly()],
	test: {
		...baseConfig.test,
		name: 'dist',
		setupFiles: ['./scripts/vitest-dist-guard.mjs'],
		server: {
			deps: {
				// Load compiled files through Node's own require, as n8n does, so a
				// test and the node under test share one instance of each module
				// (error classes keep their identity for instanceof checks).
				external: [new RegExp(`^${escapeRegExp(distRoot + sep)}`)],
			},
		},
	},
};
