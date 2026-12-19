#!/usr/bin/env node
/**
 * CI control gate: node surface + package honesty before publish/scan.
 * Fail closed. No network.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const failures = [];

if (pkg.dependencies !== undefined) {
	failures.push(`package.json must omit dependencies (found ${JSON.stringify(pkg.dependencies)})`);
}
if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+/.test(pkg.version)) {
	failures.push(`invalid version: ${pkg.version}`);
}
if (pkg.name !== '@elitelephant/n8n-nodes-stellar') {
	failures.push(`unexpected package name: ${pkg.name}`);
}

const { Stellar } = require(join(root, 'dist/nodes/Stellar/Stellar.node.js'));
const { StellarSigner } = require(join(root, 'dist/nodes/StellarSigner/StellarSigner.node.js'));
const { StellarInboundTrigger } = require(
	join(root, 'dist/nodes/StellarInboundTrigger/StellarInboundTrigger.node.js'),
);

// Stellar and Stellar Signer are versioned nodes: n8n serves one description per
// typeVersion, so every check below runs on each version's description.
function versionDescriptions(nodeType, label) {
	if (!nodeType.nodeVersions) {
		failures.push(`${label} must be a versioned node (nodeVersions missing)`);
		return [nodeType.description];
	}
	// One description per version class (typeVersion 1 and 2 of Stellar share one).
	const byVersion = new Map();
	for (const v of Object.values(nodeType.nodeVersions)) {
		byVersion.set(JSON.stringify(v.description.version), v);
	}
	const unique = [...byVersion.values()];
	const newest = Math.max(...Object.keys(nodeType.nodeVersions).map(Number));
	if (nodeType.currentVersion !== newest) {
		failures.push(`${label} default version ${nodeType.currentVersion} is not the newest (${newest})`);
	}
	return unique.map((v) => v.description);
}

const stellarVersions = versionDescriptions(new Stellar(), 'Stellar');
const signerVersions = versionDescriptions(new StellarSigner(), 'StellarSigner');
const trigger = new StellarInboundTrigger().description;

for (const d of stellarVersions) {
	if (d.usableAsTool !== true) failures.push(`Stellar v${d.version}: usableAsTool must be true`);
}
for (const d of signerVersions) {
	if (d.usableAsTool !== true) failures.push(`StellarSigner v${d.version}: usableAsTool must be true`);
}
if (trigger.usableAsTool === true) failures.push('Stellar Trigger (StellarInboundTrigger) must not set usableAsTool true');

for (const signer of signerVersions) {
	const opProp = signer.properties?.find((p) => p.name === 'operation');
	const decoy = opProp?.options?.find((o) => o && o.value === '_editorDecoy');
	const signAndSubmit = opProp?.options?.find((o) => o && o.value === 'signAndSubmit');
	// Editor heuristic: either a non-callable decoy, or a third real wallet op
	// (signAndSubmit) so Operation stays visible without a placeholder (N10).
	if (decoy) {
		if (!decoy.action || !/do not use|placeholder|decoy/i.test(String(decoy.action))) {
			failures.push(
				'StellarSigner _editorDecoy must declare a non-callable action (community scanner)',
			);
		} else if (/sign|submit|horizon|payment/i.test(String(decoy.action))) {
			failures.push('StellarSigner _editorDecoy action must not look like Sign/Submit');
		}
	} else if (!signAndSubmit?.action) {
		failures.push(
			'StellarSigner Operation must keep _editorDecoy or expose signAndSubmit with an action',
		);
	}
	for (const value of ['sign', 'submit']) {
		const opt = opProp?.options?.find((o) => o && o.value === value);
		if (!opt?.action) {
			failures.push(`StellarSigner Operation ${value} must declare action for Agent tools`);
		}
	}
	if (signAndSubmit && !signAndSubmit.action) {
		failures.push('StellarSigner Operation signAndSubmit must declare action for Agent tools');
	}
}

const { PRODUCT_REFUSE_SCOPE, isIncompletePolicy } = require(
	join(root, 'dist/nodes/StellarSigner/policyGuard.js'),
);
if (PRODUCT_REFUSE_SCOPE !== 'always') {
	failures.push(`PRODUCT_REFUSE_SCOPE expected always, got ${PRODUCT_REFUSE_SCOPE}`);
}
if (typeof isIncompletePolicy !== 'function') {
	failures.push('isIncompletePolicy must be exported from policyGuard');
}

const { MAX_SIGN_TIME_WINDOW_SECONDS } = require(
	join(root, 'dist/nodes/StellarSigner/checkPolicy.js'),
);
if (MAX_SIGN_TIME_WINDOW_SECONDS !== 3600) {
	failures.push(`MAX_SIGN_TIME_WINDOW_SECONDS expected 3600, got ${MAX_SIGN_TIME_WINDOW_SECONDS}`);
}

const { ALL_SUBMIT_OUTCOME_KINDS, FINAL_SUBMIT_KINDS, UNCERTAIN_SUBMIT_KINDS } = require(
	join(root, 'dist/transport/types.js'),
);
const all = new Set(ALL_SUBMIT_OUTCOME_KINDS);
const final = new Set(FINAL_SUBMIT_KINDS);
const uncertain = new Set(UNCERTAIN_SUBMIT_KINDS);
for (const k of FINAL_SUBMIT_KINDS) {
	if (!all.has(k)) failures.push(`FINAL kind missing from ALL: ${k}`);
	if (uncertain.has(k)) failures.push(`FINAL kind also UNCERTAIN: ${k}`);
}
for (const k of UNCERTAIN_SUBMIT_KINDS) {
	if (!all.has(k)) failures.push(`UNCERTAIN kind missing from ALL: ${k}`);
}
for (const k of ALL_SUBMIT_OUTCOME_KINDS) {
	if (!final.has(k) && !uncertain.has(k)) {
		failures.push(`ALL kind not in FINAL∪UNCERTAIN: ${k}`);
	}
}

// Pack scrub (finding 54): published docs/evidence must not ship lab owner names
// or the workspace codeword. Root cause is package.json "files" — keep COMPLIANCE
// honest about SOW pins without personal attribution.
{
	const { execSync } = require('node:child_process');
	try {
		const listing = execSync('npm pack --dry-run --json', {
			cwd: root,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const parsed = JSON.parse(listing);
		const files = Array.isArray(parsed)
			? (parsed[0]?.files ?? [])
			: (parsed.files ?? []);
		const paths = files
			.map((f) => (typeof f === 'string' ? f : f && f.path))
			.filter(Boolean)
			.map((p) => String(p).replace(/^package\//, ''));
		const banned = [/Santiago/i, /\binstaward\b/i];
		const scrubRoots = new Set([
			'COMPLIANCE.md',
			'EVIDENCE.md',
			'CREDENTIALS.md',
			'AGENTS.md',
			'README.md',
			'docs/next-steps.md',
		]);
		for (const rel of paths) {
			const scrub =
				scrubRoots.has(rel) ||
				(rel.startsWith('evidence/') && /\.(md|json)$/i.test(rel));
			if (!scrub) continue;
			let text;
			try {
				text = readFileSync(join(root, rel), 'utf8');
			} catch {
				failures.push(`packed path listed but missing on disk: ${rel}`);
				continue;
			}
			for (const re of banned) {
				if (re.test(text)) {
					failures.push(`packed path ${rel} matches ${re} (scrub before publish)`);
				}
			}
		}
	} catch (error) {
		failures.push(
			`npm pack --dry-run scrub check failed: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

// Shipped code must not carry internal review codes or plan wording in its
// comments or strings. Sources in nodes/, transport/ and credentials/, and the
// compiled dist/ files that npm ships. The Stellar network passphrases
// ("Test SDF Network ; ...", "Test SDF Future Network ; ...") are allowed.
{
	const { readdirSync } = require('node:fs');
	const codePatterns = [
		/\b[FN]\d{1,2}[A-Z]?\b/,
		/\bB0\d\b/,
		/\bP3\b/,
		/\bN4\b/,
		/\bTRG-/,
		/\bH-REUSE\b/,
		/\bfindings? \d+/i,
		/flow-probes/i,
		/tip-candidate/i,
		/\bCoA\b/,
		/\bIntegrador\b/i,
		/\bSOW\b/,
		/\bSDF\b(?! (Future )?Network ;)/,
	];
	const scanned = [
		{ dir: 'nodes', ext: /\.ts$/ },
		{ dir: 'transport', ext: /\.ts$/ },
		{ dir: 'credentials', ext: /\.ts$/ },
		{ dir: 'dist', ext: /\.js$|\.d\.ts$/ },
	];
	for (const { dir, ext } of scanned) {
		let entries;
		try {
			entries = readdirSync(join(root, dir), { recursive: true, withFileTypes: true });
		} catch {
			failures.push(`${dir}/ is missing (run npm run build first)`);
			continue;
		}
		for (const entry of entries) {
			if (!entry.isFile() || !ext.test(entry.name)) continue;
			const parent = entry.parentPath ?? entry.path;
			const rel = join(parent, entry.name).slice(root.length + 1);
			const lines = readFileSync(join(parent, entry.name), 'utf8').split('\n');
			lines.forEach((line, i) => {
				for (const re of codePatterns) {
					if (re.test(line)) failures.push(`${rel}:${i + 1} matches ${re} (internal code in shipped code)`);
				}
			});
		}
	}
}

if (failures.length) {
	console.error('assert-package-controls FAILED:');
	for (const f of failures) console.error(` - ${f}`);
	process.exit(1);
}

console.log(
	JSON.stringify(
		{
			ok: true,
			name: pkg.name,
			version: pkg.version,
			usableAsTool: { stellar: true, signer: true, trigger: false },
			versions: {
				stellar: stellarVersions.map((d) => d.version),
				signer: signerVersions.map((d) => d.version),
			},
			policy: { refuse: PRODUCT_REFUSE_SCOPE },
			submitKinds: ALL_SUBMIT_OUTCOME_KINDS.length,
			maxSignWindowSeconds: MAX_SIGN_TIME_WINDOW_SECONDS,
		},
		null,
		2,
	),
);
