/**
 * The Stellar Wallet credential Test reads the signing policy the way Sign does.
 *
 * Every policy that Sign would refuse fails the Test, naming the field and
 * never repeating the entered value. The Test makes no network call and reads
 * nothing from `this`. Keys are generated in memory per test.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { testStellarWalletCredential } from '../credentials/horizonCredentialTest';
import { StellarWalletApi } from '../credentials/StellarWalletApi.credentials';
import { parsePolicyFields } from '../nodes/StellarSigner/policyParse';

const PASSPHRASE = 'Test SDF Network ; September 2015';
const SEED = sdk.Keypair.random().secret();
const DESTINATION = sdk.Keypair.random().publicKey();

const good = {
	horizonUrl: 'https://horizon-testnet.stellar.org',
	networkPassphrase: PASSPHRASE,
	secretKey: SEED,
	maxAmounts: 'XLM=10',
	allowedDestinations: DESTINATION,
	allowedOperations: 'payment',
	allowedAssets: 'XLM',
	maxFee: 1000,
	allowMessageSigning: false,
};

/** A `this` that fails on any read: the Test must not reach for helpers or the network. */
function untouchable(touched: string[]) {
	return new Proxy(
		{},
		{
			get(_t, prop) {
				touched.push(String(prop));
				throw new Error(`credential Test touched this.${String(prop)}`);
			},
		},
	);
}

async function runTest(data: Record<string, unknown>, touched: string[] = []) {
	return await testStellarWalletCredential.call(untouchable(touched) as never, { data } as never);
}

const MALFORMED: Array<{ label: string; patch: Record<string, unknown>; field: string; value?: string }> = [
	{ label: 'Maximum Amounts with an asset and no amount', patch: { maxAmounts: 'XLM' }, field: 'Maximum Amounts' },
	{
		label: 'Maximum Amounts with an amount that is not a number',
		patch: { maxAmounts: 'XLM=abcq' },
		field: 'Maximum Amounts',
		value: 'abcq',
	},
	{
		label: 'Allowed Destinations with text that is not an account',
		patch: { allowedDestinations: 'not-a-g-key' },
		field: 'Allowed Destinations',
		value: 'not-a-g-key',
	},
	{
		label: 'Allowed Destinations with a short G text',
		patch: { allowedDestinations: 'GABCQ' },
		field: 'Allowed Destinations',
		value: 'GABCQ',
	},
	{
		label: 'Allowed Operations with a misspelled operation',
		patch: { allowedOperations: 'paymnt' },
		field: 'Allowed Operations',
		value: 'paymnt',
	},
	{
		label: 'Allowed Assets with a code and no issuer',
		patch: { allowedAssets: 'XLMQ:' },
		field: 'Allowed Assets',
		value: 'XLMQ:',
	},
	{ label: 'Maximum Fee of 1 stroop', patch: { maxFee: 1 }, field: 'Maximum Fee' },
	{ label: 'Maximum Fee of 99 stroops', patch: { maxFee: 99 }, field: 'Maximum Fee' },
	{
		label: 'Allow Message Signing given as text',
		patch: { allowMessageSigning: 'yesq' },
		field: 'Allow Message Signing',
		value: 'yesq',
	},
];

describe('Wallet credential Test fails a policy that Sign would refuse', () => {
	it.each(MALFORMED)('$label: red, names the field, no network call', async ({ patch, field, value }) => {
		const touched: string[] = [];
		const result = await runTest({ ...good, ...patch }, touched);
		expect(result.status).toBe('Error');
		expect(result.message).toContain(`'${field}'`);
		expect(touched).toEqual([]);
		if (value !== undefined) {
			expect(result.message).not.toContain(value);
		}
		expect(result.message).not.toContain(SEED);
		// Same answer as the parser Sign runs.
		expect(parsePolicyFields({ ...good, ...patch }).ok).toBe(false);
	});

	it('the Maximum Fee message gives the network minimum of 100 stroops', async () => {
		const result = await runTest({ ...good, maxFee: 1 });
		expect(result.message).toMatch(/100 stroops/);
	});

	it('a secret seed pasted into a policy field is not repeated', async () => {
		const result = await runTest({ ...good, allowedDestinations: SEED });
		expect(result.status).toBe('Error');
		expect(result.message).not.toContain(SEED);
	});
});

describe('Wallet credential Test passes a policy that Sign accepts', () => {
	it.each([100, 1000, '100'])('Maximum Fee %s passes', async (maxFee) => {
		const result = await runTest({ ...good, maxFee });
		expect(result).toEqual({ status: 'OK', message: 'Connection tested successfully' });
	});

	it('passes with a context that has no helpers at all, and makes no request', async () => {
		const touched: string[] = [];
		const result = await runTest({ ...good }, touched);
		expect(result.status).toBe('OK');
		expect(touched).toEqual([]);
		const bare = await testStellarWalletCredential.call({} as never, { data: { ...good } } as never);
		expect(bare.status).toBe('OK');
	});

	it('empty Allowed Operations and Allowed Assets still pass (payment only, any listed asset)', async () => {
		const result = await runTest({ ...good, allowedOperations: '', allowedAssets: '' });
		expect(result.status).toBe('OK');
	});
});

describe('Wallet credential Maximum Fee field text', () => {
	it('says the fee must be at least the 100-stroop network minimum', () => {
		const field = new StellarWalletApi().properties.find((p) => p.name === 'maxFee');
		expect(String(field?.description ?? '')).toMatch(/at least 100/);
	});
});
