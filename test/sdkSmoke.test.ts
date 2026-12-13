/**
 * Bundled @stellar/stellar-sdk/base smoke: Address / StrKey surface for CAP-84 era SDK.
 * No network. Verifies the rebundled package exports what Sign/Build need.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const unbundled = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');
const bundled = require(join(root, 'dist/bundled/stellar-base.js')) as typeof import('@stellar/stellar-sdk/base');
const pkg = require(join(root, 'package.json')) as { devDependencies: Record<string, string> };

describe('stellar-sdk /base smoke (CAP-84 / protocol 30 pin)', () => {
	it('pins @stellar/stellar-sdk to 17.5.x', () => {
		expect(pkg.devDependencies['@stellar/stellar-sdk']).toMatch(/^17\.(?:[3-9]|\d{2,})\./);
		expect(pkg.devDependencies['@stellar/stellar-sdk']).toBe('17.5.0');
	});

	it('exposes Address and StrKey on unbundled and bundled /base', () => {
		for (const sdk of [unbundled, bundled]) {
			expect(typeof sdk.Address).toBe('function');
			// StrKey is a namespace object on some cuts and a constructor function on 17.5.x.
			expect(['object', 'function']).toContain(typeof sdk.StrKey);
			expect(typeof sdk.StrKey.isValidEd25519PublicKey).toBe('function');
			expect(typeof sdk.Keypair).toBe('function');
			expect(typeof sdk.TransactionBuilder).toBe('function');
		}
	});

	it('Address.fromString accepts G accounts; Contract helper present', () => {
		const g = unbundled.Keypair.random().publicKey();
		const addr = unbundled.Address.fromString(g);
		expect(addr.toString()).toBe(g);
		expect(typeof unbundled.Contract).toBe('function');

		const bundledAddr = bundled.Address.fromString(g);
		expect(bundledAddr.toString()).toBe(g);
	});

	it('StrKey exposes contract + muxed-contract (W) validators used by CAP-84 era SDK', () => {
		const g = unbundled.Keypair.random().publicKey();
		expect(unbundled.StrKey.isValidEd25519PublicKey(g)).toBe(true);
		expect(unbundled.StrKey.isValidEd25519PublicKey('W' + 'X'.repeat(55))).toBe(false);

		const strkey = unbundled.StrKey as Record<string, unknown>;
		expect(typeof strkey.isValidContract).toBe('function');
		expect(typeof strkey.encodeContract).toBe('function');
		expect(typeof strkey.isValidMuxedContract).toBe('function');
		expect(typeof strkey.encodeMuxedContract).toBe('function');
		expect(typeof bundled.StrKey.isValidEd25519PublicKey).toBe('function');
		expect(typeof (bundled.StrKey as Record<string, unknown>).isValidMuxedContract).toBe(
			'function',
		);
		expect(typeof unbundled.Address.muxedContract).toBe('function');
		expect(typeof bundled.Address.muxedContract).toBe('function');
	});
});
