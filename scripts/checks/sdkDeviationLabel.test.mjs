/**
 * The bundled SDK is not the version the SOW pins. The docs say so in one
 * agreed sentence (scripts/lib/allowedPhrases.json), never as "compliant" or
 * "superseded", and every place that names the bundled version agrees with
 * package.json and the installed SDK. Also keeps the two texts the SOW asks
 * for next to the bundle: the SDK license notice and the bundle and shim
 * explanation. Presence only; this does not judge whether they are correct.
 * Reads files, so it lives here and not in test/.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { packageJson, packagePath } from '../lib/packageFiles.mjs';

const read = (rel) => readFileSync(packagePath(rel), 'utf8');
const phrases = JSON.parse(read('scripts/lib/allowedPhrases.json'));
const { label, files: labelFiles, pinnedBySow } = phrases.sdkPinDeviation;

const squash = (text) => text.replace(/\s+/g, ' ');
const pinned = packageJson().devDependencies['@stellar/stellar-sdk'];
const installed = JSON.parse(read('node_modules/@stellar/stellar-sdk/package.json')).version;

test('the SDK pin in package.json is the installed SDK version, exact', () => {
	assert.match(pinned, /^\d+\.\d+\.\d+$/, `package.json pin is not exact: ${pinned}`);
	assert.equal(installed, pinned, `installed SDK ${installed} differs from the pin ${pinned}`);
});

test('when the bundled SDK is not the SOW version, each listed file carries the label', () => {
	if (pinned === pinnedBySow) return;
	for (const file of labelFiles) {
		assert.ok(squash(read(file)).includes(label), `${file} does not carry the SDK deviation label`);
	}
});

test('no listed file calls the SDK deviation superseded or compliant', () => {
	for (const file of labelFiles) {
		read(file)
			.split('\n')
			.forEach((line, i) => {
				if (/17\.1\.0|\bSDK\b|stellar-sdk|\bpin\b/i.test(line)) {
					assert.doesNotMatch(line, /superseded|\bcompliant\b/i, `${file}:${i + 1} softens the deviation`);
				}
			});
	}
});

test('every SDK version string in the docs and the notices is the bundled version', () => {
	const notices = read('THIRD_PARTY_NOTICES.md');
	const heading = notices.match(/^## @stellar\/stellar-sdk@(\S+)/m);
	assert.ok(heading, 'THIRD_PARTY_NOTICES.md has no @stellar/stellar-sdk heading');
	assert.equal(heading[1], pinned, 'the notices heading names another SDK version');
	for (const file of ['COMPLIANCE.md', 'README.md']) {
		const text = squash(read(file)).split(label).join('');
		const versions = text.match(/\b17\.\d+\.\d+\b/g) ?? [];
		for (const version of versions) {
			assert.equal(version, pinned, `${file} names SDK ${version} outside the deviation label`);
		}
	}
});

test('THIRD_PARTY_NOTICES.md keeps the SDK Apache-2.0 license text under its heading', () => {
	const notices = read('THIRD_PARTY_NOTICES.md');
	const start = notices.search(/^## @stellar\/stellar-sdk@/m);
	assert.ok(start >= 0, 'no SDK heading');
	const rest = notices.slice(start + 3);
	const next = rest.search(/^## /m);
	const section = next >= 0 ? rest.slice(0, next) : rest;
	assert.match(section, /License field: Apache-2\.0/);
	assert.match(section, /Apache License/);
	assert.match(section, /Version 2\.0/);
});

function section(text, heading) {
	const at = text.search(new RegExp(`^##+ ${heading}\\s*$`, 'm'));
	if (at < 0) return null;
	const rest = text.slice(at).split('\n').slice(1).join('\n');
	const next = rest.search(/^##+ /m);
	return (next >= 0 ? rest.slice(0, next) : rest).trim();
}

test('COMPLIANCE.md keeps its Bundle and globalThis shim sections with text', () => {
	const compliance = read('COMPLIANCE.md');
	for (const heading of ['Bundle', '`globalThis` shim']) {
		const body = section(compliance, heading);
		assert.ok(body, `COMPLIANCE.md lost its "${heading}" section`);
		assert.ok(body.length > 0, `COMPLIANCE.md "${heading}" section is empty`);
	}
});
