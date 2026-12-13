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
const { StellarTrigger } = require(join(root, 'dist/nodes/StellarTrigger/StellarTrigger.node.js'));

const stellar = new Stellar().description;
const signer = new StellarSigner().description;
const trigger = new StellarTrigger().description;

if (stellar.usableAsTool !== true) failures.push('Stellar.usableAsTool must be true');
if (signer.usableAsTool !== true) failures.push('StellarSigner.usableAsTool must be true');
if (trigger.usableAsTool === true) failures.push('StellarTrigger must not set usableAsTool true');

{
	const opProp = signer.properties?.find((p) => p.name === 'operation');
	const decoy = opProp?.options?.find((o) => o && o.value === '_editorDecoy');
	if (!decoy) {
		failures.push('StellarSigner Operation must keep _editorDecoy for the editor heuristic');
	} else if (!decoy.action || !/do not use|placeholder|decoy/i.test(String(decoy.action))) {
		// Scanner requires action on every Operation option; wording must discourage Agent use.
		failures.push(
			'StellarSigner _editorDecoy must declare a non-callable action (community scanner)',
		);
	} else if (/sign|submit|horizon|payment/i.test(String(decoy.action))) {
		failures.push('StellarSigner _editorDecoy action must not look like Sign/Submit');
	}
	for (const value of ['sign', 'submit']) {
		const opt = opProp?.options?.find((o) => o && o.value === value);
		if (!opt?.action) {
			failures.push(`StellarSigner Operation ${value} must declare action for Agent tools`);
		}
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
			policy: { refuse: PRODUCT_REFUSE_SCOPE },
			submitKinds: ALL_SUBMIT_OUTCOME_KINDS.length,
			maxSignWindowSeconds: MAX_SIGN_TIME_WINDOW_SECONDS,
		},
		null,
		2,
	),
);
