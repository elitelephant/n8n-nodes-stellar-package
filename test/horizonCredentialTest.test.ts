import { describe, expect, it } from 'vitest';
import { StellarApi } from '../credentials/StellarApi.credentials';
import { StellarWalletApi } from '../credentials/StellarWalletApi.credentials';
import { testStellarWalletCredential } from '../credentials/horizonCredentialTest';
import { WHY } from '../nodes/StellarSigner/policyGuard';
import * as sdk from '@stellar/stellar-sdk/base';

const PASSPHRASE = 'Test SDF Network ; September 2015';
/** Checksum-valid throwaway seed (not a funded account). Regenerated each process. */
const VALID_SEED = sdk.Keypair.random().secret();
/** Well-formed S-shape that fails StrKey checksum. */
const BAD_CHECKSUM_SEED = `S${'A'.repeat(55)}`;
const G_ADDRESS = sdk.Keypair.random().publicKey();

const completePolicy = {
	maxAmounts: 'XLM=10',
	allowedDestinations: G_ADDRESS,
	maxFee: 1000,
};

const baseWalletData = {
	horizonUrl: 'https://horizon-testnet.stellar.org',
	networkPassphrase: PASSPHRASE,
	secretKey: VALID_SEED,
	...completePolicy,
};

/**
 * What the credential Test gets as `this`. Any property read means the test
 * reached for a helper (network or otherwise); the Wallet test must not.
 */
function untouchableContext(touched: string[]) {
	return new Proxy(
		{},
		{
			get(_target, prop) {
				touched.push(String(prop));
				throw new Error(`credential Test touched this.${String(prop)}`);
			},
		},
	);
}

describe('Stellar API credential Test is declarative', () => {
	const credential = new StellarApi();

	it('is a request description, not a function', () => {
		expect(typeof credential.test).toBe('object');
	});

	it('asks the credential Horizon URL for its root', () => {
		const test = credential.test as { request?: { baseURL?: string; url?: string } };
		expect(test.request?.baseURL).toBe('={{$credentials.horizonUrl}}');
		expect(test.request?.url).toBe('/');
	});

	it('fails a URL whose root answer has no network_passphrase, with a Horizon-specific text', () => {
		const test = credential.test as {
			rules?: Array<{ type: string; properties: { key: string; value: unknown; message: string } }>;
		};
		expect(test.rules).toHaveLength(1);
		const rule = test.rules![0]!;
		expect(rule.type).toBe('responseSuccessBody');
		expect(rule.properties.key).toBe('network_passphrase');
		expect(rule.properties.value).toBeUndefined();
		expect(rule.properties.message).toMatch(/did not answer like Horizon/);
	});

	it('does not carry the network passphrase check any more (nodes pin it when they run)', () => {
		const text = JSON.stringify(credential.properties.map((p) => p.description));
		expect(text).not.toMatch(/Credential Test compares/i);
		expect(text).not.toMatch(/Credential Test checks Horizon-shaped JSON and that Network Passphrase matches/i);
	});
});

describe('Stellar Wallet credential Test makes no network call', () => {
	const credential = new StellarWalletApi();

	it('is a function (local checks only)', () => {
		expect(typeof credential.test).toBe('function');
	});

	it('succeeds for a checksum-valid secret key and a complete policy, touching nothing on this', async () => {
		const touched: string[] = [];
		const result = await testStellarWalletCredential.call(untouchableContext(touched) as never, {
			data: { ...baseWalletData },
		});
		expect(result).toEqual({ status: 'OK', message: 'Connection tested successfully' });
		expect(touched).toEqual([]);
	});

	it('is the function the credential type exposes', () => {
		expect(credential.test).toBe(testStellarWalletCredential);
	});

	it('fails distinctly for a missing Horizon URL', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, horizonUrl: '  ' },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/Horizon URL is required/);
	});

	it('fails distinctly for a missing Network Passphrase', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, networkPassphrase: '' },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/Network Passphrase is required/);
	});

	it('fails distinctly for a missing secret key', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, secretKey: '' },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/Secret Key is required/);
	});

	it('fails distinctly for a public G-address in the secret key field', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, secretKey: G_ADDRESS },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/public G-address/i);
	});

	it('fails distinctly for a well-formed secret key with a bad checksum, without echoing it', async () => {
		expect(sdk.StrKey.isValidEd25519SecretSeed(BAD_CHECKSUM_SEED)).toBe(false);
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, secretKey: BAD_CHECKSUM_SEED },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toMatch(/checksum|malformed/i);
		expect(result.message).not.toContain(BAD_CHECKSUM_SEED);
	});

	it('never echoes a valid secret key, whatever else fails', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, maxAmounts: '' },
		});
		expect(result.status).toBe('Error');
		expect(JSON.stringify(result)).not.toContain(VALID_SEED);
	});

	it('fails with the combined WHY when several policy bounds are missing', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, maxAmounts: '', allowedDestinations: '', maxFee: 0 },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.incompletePolicy);
	});

	it('fails with the missing-Maximum-Amounts WHY when only amounts are blank', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, maxAmounts: '' },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingMaxAmounts);
	});

	it('fails with the missing-Allowed-Destinations WHY when only destinations are blank', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, allowedDestinations: '' },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingAllowedDestinations);
	});

	it('fails with the missing-Maximum-Fee WHY when the fee is zero', async () => {
		const result = await testStellarWalletCredential.call(untouchableContext([]) as never, {
			data: { ...baseWalletData, maxFee: 0 },
		});
		expect(result.status).toBe('Error');
		expect(result.message).toBe(WHY.missingMaxFee);
	});
});
