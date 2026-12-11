import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	KNOWN_OPERATION_TYPES,
	POLICY_LABELS,
	formatPolicyProblem,
	parsePolicyFields,
	parseSecretKeyFormat,
	parseWalletCredentialFields,
} = require(join(root, 'dist/nodes/StellarSigner/policyParse.js')) as typeof import('../nodes/StellarSigner/policyParse');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

/** Runtime-only fixture secret — never hardcode a seed string in source. */
function fixtureWallet() {
	const kp = sdk.Keypair.random();
	return {
		secretKey: kp.secret(),
		publicKey: kp.publicKey(),
	};
}

function assertNoSecretLeak(secret: string, value: unknown) {
	// Empty markers are not secrets; String.prototype.includes('') is always true.
	if (secret === '') return;
	const serialized = JSON.stringify(value, (_key, item) =>
		typeof item === 'bigint' ? item.toString() : item,
	);
	expect(serialized).not.toContain(secret);
	if (typeof value === 'string') {
		expect(value).not.toContain(secret);
	}
}

describe('parseSecretKeyFormat', () => {
	it('accepts a valid seed without returning it', () => {
		const { secretKey } = fixtureWallet();
		const result = parseSecretKeyFormat(secretKey);
		expect(result).toEqual({ ok: true });
		assertNoSecretLeak(secretKey, result);
	});

	it('rejects missing, non-text, and invalid seeds without echoing input', () => {
		const bogus = 'not-a-secret-but-marker-XYZLEAK';
		for (const value of [undefined, null, '', 12, bogus, 'S' + 'A'.repeat(55)]) {
			const result = parseSecretKeyFormat(value);
			expect(result.ok).toBe(false);
			if (!result.ok) {
				expect(result.invalid.field).toBe(POLICY_LABELS.secretKey);
				assertNoSecretLeak(bogus, result);
				assertNoSecretLeak(String(value ?? ''), result);
			}
		}
	});
});

describe('parsePolicyFields (fail-closed)', () => {
	it('parses a complete policy and normalizes XLM/native amounts to stroops', () => {
		const dest = sdk.Keypair.random().publicKey();
		const result = parsePolicyFields({
			allowedOperations: 'payment\ncreateAccount',
			maxAmounts: 'XLM=10\nnative=10',
			allowedAssets: 'XLM',
			allowedDestinations: dest,
			maxFee: 1000,
			allowMessageSigning: false,
		});
		// Duplicate asset lines (XLM + native) fail closed
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.invalid.field).toBe(POLICY_LABELS.maxAmounts);
			expect(result.invalid.problem).toMatch(/same asset/);
		}

		const ok = parsePolicyFields({
			allowedOperations: 'payment',
			maxAmounts: 'XLM=10.5',
			allowedAssets: 'native',
			allowedDestinations: dest,
			maxFee: '2000',
			allowMessageSigning: true,
		});
		expect(ok.ok).toBe(true);
		if (ok.ok) {
			expect(ok.policy.allowedOperations).toEqual(['payment']);
			expect(ok.policy.allowedAssets).toEqual(['XLM']);
			expect(ok.policy.allowedDestinations).toEqual([dest]);
			expect(ok.policy.maxFee).toBe(2000n);
			expect(ok.policy.allowMessageSigning).toBe(true);
			expect(ok.policy.maxAmounts?.get('XLM')).toBe(105_000_000n);
		}
	});

	it('treats empty lists as omitted limits but requires positive Maximum Fee', () => {
		const zeroFee = parsePolicyFields({
			allowedOperations: '',
			maxAmounts: '',
			allowedAssets: '',
			allowedDestinations: '',
			maxFee: 0,
			allowMessageSigning: false,
		});
		expect(zeroFee.ok).toBe(false);
		if (!zeroFee.ok) {
			expect(zeroFee.invalid.field).toBe(POLICY_LABELS.maxFee);
		}

		const result = parsePolicyFields({
			allowedOperations: '',
			maxAmounts: '',
			allowedAssets: '',
			allowedDestinations: '',
			maxFee: 1000,
			allowMessageSigning: false,
		});
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.policy.allowedOperations).toEqual(['payment']);
			expect(result.policy.maxAmounts).toBeUndefined();
			expect(result.policy.allowedAssets).toBeUndefined();
			expect(result.policy.allowedDestinations).toBeUndefined();
			expect(result.policy.maxFee).toBe(1000n);
			expect(result.policy.allowMessageSigning).toBe(false);
		}
	});

	it('rejects non-payment operation types in Allowed Operations', () => {
		const result = parsePolicyFields({
			allowedOperations: 'accountMerge',
			maxFee: 1000,
			allowMessageSigning: false,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.invalid.field).toBe(POLICY_LABELS.allowedOperations);
		}
	});

	it('fails closed on illegible operations, assets, destinations, fee, and boolean', () => {
		expect(parsePolicyFields({ allowedOperations: 'notAnOp' }).ok).toBe(false);
		expect(parsePolicyFields({ allowedAssets: 'NOISSUER' }).ok).toBe(false);
		expect(parsePolicyFields({ allowedDestinations: 'not-an-address' }).ok).toBe(false);
		expect(parsePolicyFields({ maxAmounts: 'XLM=nope' }).ok).toBe(false);
		expect(parsePolicyFields({ maxFee: -1 }).ok).toBe(false);
		expect(parsePolicyFields({ maxFee: 1.5 }).ok).toBe(false);
		expect(parsePolicyFields({ allowMessageSigning: 'yes' }).ok).toBe(false);
		expect(parsePolicyFields({ allowedOperations: 12 as unknown as string }).ok).toBe(false);
	});

	it('never echoes fixture secret when a policy field was used as a dump site', () => {
		const { secretKey } = fixtureWallet();
		const cases = [
			{ allowedOperations: secretKey },
			{ maxAmounts: secretKey },
			{ allowedAssets: secretKey },
			{ allowedDestinations: secretKey },
			{ maxFee: secretKey },
		];
		for (const fields of cases) {
			const result = parsePolicyFields(fields);
			expect(result.ok).toBe(false);
			assertNoSecretLeak(secretKey, result);
			if (!result.ok) {
				assertNoSecretLeak(secretKey, formatPolicyProblem(result.invalid));
			}
		}
	});

	it('lists known operation types used by the parser', () => {
		expect(KNOWN_OPERATION_TYPES).toContain('payment');
		expect(KNOWN_OPERATION_TYPES).toContain('createAccount');
		expect(KNOWN_OPERATION_TYPES).toContain('pathPaymentStrictSend');
	});
});

describe('parseWalletCredentialFields', () => {
	it('requires a valid secret and a readable policy; outputs never contain the secret', () => {
		const { secretKey } = fixtureWallet();
		const dest = sdk.Keypair.random().publicKey();
		const good = parseWalletCredentialFields({
			secretKey,
			maxAmounts: 'XLM=1',
			allowedDestinations: dest,
			maxFee: 1000,
			allowMessageSigning: false,
		});
		expect(good.ok).toBe(true);
		assertNoSecretLeak(secretKey, good);

		const badSecret = parseWalletCredentialFields({
			secretKey: 'bad',
			maxAmounts: 'XLM=1',
			allowedDestinations: dest,
			maxFee: 1000,
		});
		expect(badSecret.ok).toBe(false);
		assertNoSecretLeak(secretKey, badSecret);

		const badPolicy = parseWalletCredentialFields({
			secretKey,
			maxAmounts: '===',
			allowedDestinations: dest,
			maxFee: 1000,
		});
		expect(badPolicy.ok).toBe(false);
		assertNoSecretLeak(secretKey, badPolicy);
	});
});

describe('stellarApi stays secret-free (credential shape)', () => {
	it('StellarApi properties do not declare secretKey', () => {
		const { StellarApi } = require(join(
			root,
			'dist/credentials/StellarApi.credentials.js',
		)) as typeof import('../credentials/StellarApi.credentials');
		const api = new StellarApi();
		const names = api.properties.map((p) => p.name);
		expect(names).toEqual(['horizonUrl', 'networkPassphrase']);
		expect(names).not.toContain('secretKey');
	});

	it('StellarWalletApi declares secretKey + full policy fields', () => {
		const { StellarWalletApi } = require(join(
			root,
			'dist/credentials/StellarWalletApi.credentials.js',
		)) as typeof import('../credentials/StellarWalletApi.credentials');
		const wallet = new StellarWalletApi();
		expect(wallet.name).toBe('stellarWalletApi');
		const names = wallet.properties.map((p) => p.name);
		expect(names).toEqual([
			'secretKey',
			'horizonUrl',
			'networkPassphrase',
			'allowedOperations',
			'maxAmounts',
			'allowedAssets',
			'allowedDestinations',
			'maxFee',
			'allowMessageSigning',
		]);
		const secretProp = wallet.properties.find((p) => p.name === 'secretKey');
		expect(secretProp?.typeOptions).toMatchObject({ password: true });
		expect(wallet.test?.request).toMatchObject({
			baseURL: '={{$credentials.horizonUrl}}',
			url: '/',
		});
	});
});
