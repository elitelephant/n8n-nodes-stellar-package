#!/usr/bin/env node
/**
 * Mutation job: checks that the test suite fails when a guard is removed.
 *
 * Each entry of the spec names one source file, one exact piece of text that
 * must occur there exactly once, and the text that replaces it (the
 * "mutant"). For every entry the job edits a throwaway copy of the package,
 * runs the unit suite there and records whether the suite caught the change
 * (any failing test) or let it survive (all tests still pass).
 *
 * The working tree is never edited: the copy lives in a temp folder and is
 * removed at the end (keep it with --keep). The copy reuses node_modules
 * through a symlink and needs dist/ from `npm run build` (some tests import
 * the bundled SDK from dist/bundled).
 *
 * Usage:
 *   node scripts/mutate.mjs [--spec test/mutation/spec.json]
 *                           [--out mutation-out/results.jsonl]
 *                           [--only M17,M19] [--dry-run] [--keep]
 *                           [--root <package dir>]
 *
 * --dry-run only checks that every spec entry's text occurs exactly once in
 * its file, without running the suite. Exit 1 when an entry is stale.
 *
 * Results are JSON lines, one per mutant:
 *   { id, cat, file, line, caught, status, failed, tests }  or
 *   { id, cat, file, error: "find occurs N times" }
 * Compare them with the accepted survivors with scripts/mutsum.mjs.
 */
import { spawnSync } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SUITE_TIMEOUT_MS = 150_000;
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const COPY_SKIP = new Set(['node_modules', '.git', 'mutation-out']);

export function parseArgs(argv) {
	const opts = {
		root: SCRIPT_ROOT,
		spec: null,
		out: null,
		only: null,
		dryRun: false,
		keep: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		const next = () => {
			const v = argv[++i];
			if (v === undefined) throw new Error(`${a} needs a value`);
			return v;
		};
		if (a === '--root') opts.root = resolve(next());
		else if (a === '--spec') opts.spec = next();
		else if (a === '--out') opts.out = next();
		else if (a === '--only') opts.only = next().split(',').filter(Boolean);
		else if (a === '--dry-run') opts.dryRun = true;
		else if (a === '--keep') opts.keep = true;
		else throw new Error(`unknown argument ${a}`);
	}
	opts.spec = resolve(opts.root, opts.spec ?? 'test/mutation/spec.json');
	opts.out = resolve(opts.root, opts.out ?? 'mutation-out/results.jsonl');
	return opts;
}

export function loadSpec(specPath) {
	const specs = JSON.parse(readFileSync(specPath, 'utf8'));
	if (!Array.isArray(specs)) throw new Error(`${specPath}: expected a JSON array`);
	const seen = new Set();
	for (const s of specs) {
		for (const key of ['id', 'cat', 'file', 'find', 'replace']) {
			if (typeof s[key] !== 'string') throw new Error(`${specPath}: entry ${s.id ?? '?'} lacks ${key}`);
		}
		if (seen.has(s.id)) throw new Error(`${specPath}: duplicate id ${s.id}`);
		if (s.find === s.replace) throw new Error(`${specPath}: ${s.id} replaces text with itself`);
		seen.add(s.id);
	}
	return specs;
}

/** Where the find text sits: { count, line } (line of the first hit, 1-based). */
export function locate(text, find) {
	const count = text.split(find).length - 1;
	const idx = text.indexOf(find);
	const line = idx === -1 ? null : text.slice(0, idx).split('\n').length;
	return { count, line };
}

export function dryRun(root, specs) {
	const rows = [];
	for (const s of specs) {
		const path = join(root, s.file);
		if (!existsSync(path)) {
			rows.push({ id: s.id, cat: s.cat, file: s.file, error: 'file missing' });
			continue;
		}
		const { count, line } = locate(readFileSync(path, 'utf8'), s.find);
		rows.push(
			count === 1
				? { id: s.id, cat: s.cat, file: s.file, line, ok: true }
				: { id: s.id, cat: s.cat, file: s.file, error: `find occurs ${count} times` },
		);
	}
	return rows;
}

function makeCopy(root) {
	for (const need of ['node_modules', 'dist/bundled/stellar-base.js']) {
		if (!existsSync(join(root, need))) {
			throw new Error(`${need} missing in ${root}: run npm ci and npm run build first`);
		}
	}
	const work = mkdtempSync(join(tmpdir(), 'stellar-mutation-'));
	cpSync(root, work, {
		recursive: true,
		verbatimSymlinks: true,
		filter: (src) => {
			const rel = relative(root, src);
			if (rel === '') return true;
			return !COPY_SKIP.has(rel.split(sep)[0]);
		},
	});
	symlinkSync(join(root, 'node_modules'), join(work, 'node_modules'), 'dir');
	return work;
}

function runSuite(cwd) {
	const vitest = join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
	const res = spawnSync(process.execPath, [vitest, 'run', '--bail', '1', '--reporter=dot'], {
		cwd,
		encoding: 'utf8',
		timeout: SUITE_TIMEOUT_MS,
		env: { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' },
	});
	// Strip colour codes so they do not end up in the results file.
	const text = `${res.stdout ?? ''}${res.stderr ?? ''}`.replace(ANSI_COLOUR, '');
	const failed = [
		...new Set((text.match(/FAIL\s+[^\n]*test\/[^\n]*/g) ?? []).map((x) => x.trim().slice(0, 160))),
	].slice(0, 3);
	const tests = text.match(/Tests\s+([^\n]*)/)?.[1]?.trim() ?? null;
	return { status: res.status, signal: res.signal, failed, tests };
}

export function main(argv) {
	const opts = parseArgs(argv);
	const all = loadSpec(opts.spec);
	const specs = opts.only ? all.filter((s) => opts.only.includes(s.id)) : all;
	if (opts.only) {
		const missing = opts.only.filter((id) => !all.some((s) => s.id === id));
		if (missing.length) throw new Error(`unknown mutant ids: ${missing.join(', ')}`);
	}

	if (opts.dryRun) {
		const rows = dryRun(opts.root, specs);
		const stale = rows.filter((r) => r.error);
		for (const r of stale) console.log(`STALE ${r.id} ${r.file}: ${r.error}`);
		console.log(`dry run: ${rows.length} entries, ${rows.length - stale.length} apply once, ${stale.length} stale`);
		return stale.length ? 1 : 0;
	}

	mkdirSync(dirname(opts.out), { recursive: true });
	writeFileSync(opts.out, '');
	const work = makeCopy(opts.root);
	console.log(`copy: ${work}`);
	try {
		const base = runSuite(work);
		if (base.status !== 0) {
			console.error(`unmutated suite fails in the copy (status ${base.status}); nothing to compare`);
			console.error(base.failed.join('\n'));
			return 2;
		}
		console.log(`unmutated suite passes (${base.tests})`);
		for (const s of specs) {
			const path = join(work, s.file);
			const orig = readFileSync(path, 'utf8');
			const { count, line } = locate(orig, s.find);
			if (count !== 1) {
				const row = { id: s.id, cat: s.cat, file: s.file, error: `find occurs ${count} times` };
				appendFileSync(opts.out, `${JSON.stringify(row)}\n`);
				console.log(`${s.id} not applied: ${row.error}`);
				continue;
			}
			writeFileSync(path, orig.replace(s.find, () => s.replace));
			let r;
			try {
				r = runSuite(work);
			} finally {
				writeFileSync(path, orig);
			}
			const caught = r.status !== 0;
			const row = { id: s.id, cat: s.cat, file: s.file, line, caught, status: r.status, failed: r.failed, tests: r.tests };
			if (r.signal) row.signal = r.signal;
			appendFileSync(opts.out, `${JSON.stringify(row)}\n`);
			console.log(`${s.id} ${caught ? 'caught' : 'SURVIVED'} ${s.file}:${line}`);
		}
	} finally {
		if (opts.keep) console.log(`kept copy: ${work}`);
		else rmSync(work, { recursive: true, force: true });
	}
	console.log(`results: ${opts.out}`);
	return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exitCode = 2;
	}
}
