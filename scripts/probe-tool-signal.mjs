#!/usr/bin/env node
/**
 * Probe: tool-signal experiment for the composite AI-tool execution signal.
 *
 * Authorized 2026-12-10: Santiago «Vamos con Experiment» / “Let's go with Experiment”.
 * Product signal (wire in Lote 2): isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'
 * (if rewireOutputLogTo is absent at runtime, the first two clauses suffice).
 *
 * Related product locks: refuse-always; incomplete-policy minimum (policyGuard).
 *
 * Does not start a long-lived n8n server by default. Prefer:
 *   PROBE_N8N_DIR=/path/to/clean-n8n-2.x node scripts/probe-tool-signal.mjs
 * or follow the probe procedure printed below.
 *
 * No Mainnet. No secrets. Do not enable publish.yml. Spike-not-evidence unless labelled.
 *
 * Exit 0: checklist + static/local probes completed (Agent runtime logs may still be blocked).
 * Exit 2: unexpected probe failure.
 */

import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const CHECKLIST = [
	'Install clean n8n 2.x. Preferred on this machine: Docker `n8nio/n8n:2.50.9` (npm install of n8n@2.50.9 on Node 26 fails native `@confluentinc/kafka-javascript` / libcurl unless `--ignore-scripts`, which is not a runnable server).',
	'For static/code probes only: `mkdir -p /tmp/n8n-nodes-stellar-2x && cd $_ && npm init -y && npm install n8n@2.50.9 --ignore-scripts` then `PROBE_N8N_DIR=/tmp/n8n-nodes-stellar-2x node scripts/probe-tool-signal.mjs`.',
	'Build this package (`npm run build`) and install into the clean n8n community/custom nodes path (label as local-only if not from npm). Docker may need `N8N_CUSTOM_EXTENSIONS` or community package install.',
	'Add a disposable workflow: AI Agent 3.1 + mock/OpenAI-compatible stub + Stellar + Signer as tools. No secrets; Testnet-only if any network call.',
	'Temporarily log inside Signer.execute (local only, do not ship): isToolExecution(), getNode().name (Tool suffix?), and getNode().rewireOutputLogTo / ai_tool.',
	'Repeat with Agent 2.x on the same n8n 2.x.',
	'Record the three fields per Agent version in Research test log.md with [V]/[S]/[I].',
	'Optional: same probe on n8n 3.x Docker with N8N_UNVERIFIED_PACKAGES_ENABLED=true.',
];

/** Fields the product composite 2B+C expects to observe. */
const SIGNAL_FIELDS = [
	{
		id: '2B-isToolExecution',
		probe: 'this.isToolExecution?.() / typeof isToolExecution',
		note: 'Research 2.3 candidate: may be false on ExecuteContext under Agent 3.1',
	},
	{
		id: '2B-nodeNameSuffix',
		probe: 'this.getNode()?.name endsWith("Tool")',
		note: 'Tool-wired nodes often get a Tool suffix in the graph',
	},
	{
		id: '2C-rewireOutputLogTo',
		probe: 'context.rewireOutputLogTo === "ai_tool" (or reachable equivalent)',
		note: 'If field absent at runtime, product uses 2B clauses only',
	},
];

function section(title) {
	console.log(`\n=== ${title} ===`);
}

function tryResolve(id) {
	try {
		return require.resolve(id);
	} catch {
		return null;
	}
}

function readPkgVersion(pkgJsonPath) {
	try {
		return JSON.parse(readFileSync(pkgJsonPath, 'utf8')).version;
	} catch {
		return null;
	}
}

function probeN8nWorkflowTypes() {
	const resolved = tryResolve('n8n-workflow/package.json');
	if (!resolved) {
		return { ok: false, reason: 'n8n-workflow not resolvable from package root' };
	}
	const version = readPkgVersion(resolved);
	const pkgDir = dirname(resolved);
	const hits = {
		isToolExecution: [],
		rewireOutputLogTo: [],
		ai_tool: [],
	};

	function walk(dir, depth) {
		if (depth > 4) return;
		let entries;
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const name of entries) {
			if (name === 'node_modules' || name === 'dist' && depth > 1) continue;
			const full = join(dir, name);
			let st;
			try {
				st = statSync(full);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				walk(full, depth + 1);
				continue;
			}
			if (!/\.(d\.ts|js|mjs|cjs|ts)$/.test(name)) continue;
			if (st.size > 2_000_000) continue;
			let text;
			try {
				text = readFileSync(full, 'utf8');
			} catch {
				continue;
			}
			const rel = full.slice(pkgDir.length + 1);
			if (text.includes('isToolExecution')) hits.isToolExecution.push(rel);
			if (text.includes('rewireOutputLogTo')) hits.rewireOutputLogTo.push(rel);
			if (text.includes("'ai_tool'") || text.includes('"ai_tool"')) hits.ai_tool.push(rel);
		}
	}

	walk(pkgDir, 0);

	return {
		ok: true,
		version,
		pkgDir,
		hits: {
			isToolExecution: hits.isToolExecution.slice(0, 12),
			rewireOutputLogTo: hits.rewireOutputLogTo.slice(0, 12),
			ai_tool: hits.ai_tool.slice(0, 12),
		},
		counts: {
			isToolExecution: hits.isToolExecution.length,
			rewireOutputLogTo: hits.rewireOutputLogTo.length,
			ai_tool: hits.ai_tool.length,
		},
	};
}

function probeCleanN8nDir(dir) {
	if (!dir) return { skipped: true, reason: 'PROBE_N8N_DIR unset' };
	if (!existsSync(dir)) return { ok: false, reason: `PROBE_N8N_DIR missing: ${dir}` };
	const pkgPath = join(dir, 'package.json');
	const n8nPkg = join(dir, 'node_modules', 'n8n', 'package.json');
	const wfPkg = join(dir, 'node_modules', 'n8n-workflow', 'package.json');
	const coreExec = join(
		dir,
		'node_modules',
		'n8n-core',
		'dist',
		'execution-engine',
		'node-execution-context',
		'execute-context.js',
	);
	const aiTools = join(dir, 'node_modules', 'n8n', 'dist', 'tool-generation', 'ai-tools.js');
	const result = {
		ok: true,
		dir,
		hasPackageJson: existsSync(pkgPath),
		n8nVersion: existsSync(n8nPkg) ? readPkgVersion(n8nPkg) : null,
		n8nWorkflowVersion: existsSync(wfPkg) ? readPkgVersion(wfPkg) : null,
		hasExecuteContext: existsSync(coreExec),
		hasAiTools: existsSync(aiTools),
		runnableHint:
			'Full `n8n start` from this tree needs native builds; on Node 26 prefer Docker image n8nio/n8n:2.50.9 for Agent runtime logs.',
	};
	if (!result.n8nVersion) {
		result.ok = false;
		result.reason = 'n8n not installed under PROBE_N8N_DIR/node_modules/n8n';
	}
	return result;
}

function probeDocker() {
	const which = spawnSync('docker', ['--version'], { encoding: 'utf8' });
	if (which.status !== 0) {
		return { available: false, detail: which.stderr || which.error?.message || 'docker missing' };
	}
	return { available: true, detail: which.stdout.trim() };
}

function main() {
	console.log('=== probe-tool-signal (composite AI-tool execution signal) ===');
	console.log('Related product locks: refuse-always; incomplete-policy minimum (policyGuard).');
	console.log('Q5=both clean n8n; Q7=0.0.x gradual; Q6=publish.yml gated.');

	section('probe procedure (Agent 3.1 + 2.x on n8n 2.x)');
	for (const [i, line] of CHECKLIST.entries()) {
		console.log(`${i + 1}. ${line}`);
	}

	section('signal fields to log (composite 2B+C)');
	for (const field of SIGNAL_FIELDS) {
		console.log(`- ${field.id}: ${field.probe}`);
		console.log(`  note: ${field.note}`);
	}

	section('local probe: n8n-workflow (devDependency)');
	const wf = probeN8nWorkflowTypes();
	if (!wf.ok) {
		console.log(`status: skip — ${wf.reason}`);
	} else {
		console.log(`n8n-workflow version: ${wf.version}`);
		console.log(`symbol counts in package tree (depth≤4): ${JSON.stringify(wf.counts)}`);
		console.log('sample paths:');
		for (const [key, paths] of Object.entries(wf.hits)) {
			console.log(`  ${key}: ${paths.length ? paths.join(', ') : '(none found in walk)'}`);
		}
	}

	section('local probe: PROBE_N8N_DIR');
	const clean = probeCleanN8nDir(process.env.PROBE_N8N_DIR);
	console.log(JSON.stringify(clean, null, 2));

	section('local probe: docker');
	const docker = probeDocker();
	console.log(JSON.stringify(docker));

	section('status');
	if (clean.ok === true) {
		console.log(
			'PROBE_N8N_DIR present for static/code probes. Runnable Agent logs still need Docker (or a native-built n8n) + package install + LLM stub + disposable workflow (checklist 3–6).',
		);
	} else if (clean.skipped) {
		console.log(
			'Clean n8n Agent runtime NOT stood up by this script. Static probes above are partial coverage only.',
		);
	} else {
		console.log(`PROBE_N8N_DIR probe failed: ${clean.reason ?? 'unknown'}`);
	}
	console.log(
		'Blocker for full per-Agent field logs this session unless Docker+stub+workflow completed: see Research test log.md.',
	);
	console.log('Record blockers + static hits in Research test log.md; product wire still uses decided 2B+C.');
	console.log('Fixtures: test/fixtures/policy-cases.json (refuse-always + incomplete-policy minimum).');
	console.log('policyGuard: nodes/StellarSigner/policyGuard.ts (ready for Lote 2).');
	process.exit(0);
}

try {
	main();
} catch (err) {
	console.error('probe-tool-signal failed:', err);
	process.exit(2);
}
