#!/usr/bin/env node
/**
 * Summarise a mutation run (scripts/mutate.mjs output) and compare it with
 * the accepted survivors in test/mutation/baseline.json.
 *
 * Fails (exit 1) when:
 * - a spec entry was not applied (its text no longer occurs exactly once),
 * - a mutant survived that the baseline does not accept,
 * - the run does not cover every spec entry (unless --partial).
 * Baseline entries that are now caught are listed so the baseline can shrink.
 *
 * Usage:
 *   node scripts/mutsum.mjs [--results mutation-out/results.jsonl]
 *                           [--baseline test/mutation/baseline.json]
 *                           [--spec test/mutation/spec.json] [--partial]
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function readResults(path) {
	return readFileSync(path, 'utf8')
		.split('\n')
		.filter(Boolean)
		.map((l) => JSON.parse(l));
}

export function compare({ results, baseline, specIds, partial = false }) {
	const accepted = new Map((baseline.acceptedSurvivors ?? []).map((b) => [b.id, b]));
	const notApplied = results.filter((r) => r.error);
	const survived = results.filter((r) => !r.error && r.caught === false);
	const caught = results.filter((r) => !r.error && r.caught === true);
	const unexpected = survived.filter((r) => !accepted.has(r.id));
	const nowCaught = caught.filter((r) => accepted.has(r.id));
	const ran = new Set(results.map((r) => r.id));
	const notRun = partial ? [] : specIds.filter((id) => !ran.has(id));
	const unknownBaseline = [...accepted.keys()].filter((id) => !specIds.includes(id));
	const ok = notApplied.length === 0 && unexpected.length === 0 && notRun.length === 0;
	return { ok, caught, survived, notApplied, unexpected, nowCaught, notRun, unknownBaseline };
}

function parseArgs(argv) {
	const opts = {
		results: 'mutation-out/results.jsonl',
		baseline: 'test/mutation/baseline.json',
		spec: 'test/mutation/spec.json',
		partial: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--partial') opts.partial = true;
		else if (['--results', '--baseline', '--spec'].includes(a)) opts[a.slice(2)] = argv[++i];
		else throw new Error(`unknown argument ${a}`);
	}
	return opts;
}

function main(argv) {
	const opts = parseArgs(argv);
	const results = readResults(resolve(ROOT, opts.results));
	const baseline = JSON.parse(readFileSync(resolve(ROOT, opts.baseline), 'utf8'));
	const specIds = JSON.parse(readFileSync(resolve(ROOT, opts.spec), 'utf8')).map((s) => s.id);
	const c = compare({ results, baseline, specIds, partial: opts.partial });

	console.log(
		`total ${results.length} caught ${c.caught.length} survived ${c.survived.length} not-applied ${c.notApplied.length}`,
	);
	for (const r of c.survived) {
		const tag = c.unexpected.includes(r) ? 'NEW SURVIVOR' : 'accepted survivor';
		console.log(`  ${tag} ${r.id} ${r.file}:${r.line} | ${r.cat}`);
	}
	for (const r of c.notApplied) console.log(`  NOT APPLIED ${r.id} ${r.file}: ${r.error}`);
	for (const id of c.notRun) console.log(`  NOT RUN ${id}`);
	for (const r of c.nowCaught) console.log(`  now caught, can leave the baseline: ${r.id}`);
	for (const id of c.unknownBaseline) console.log(`  baseline names an id that is not in the spec: ${id}`);
	console.log(c.ok ? 'mutation check passed' : 'mutation check FAILED');
	return c.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		console.error(e instanceof Error ? e.message : String(e));
		process.exitCode = 2;
	}
}
