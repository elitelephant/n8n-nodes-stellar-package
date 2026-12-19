/**
 * A retry of the same envelope in the same run is not debited twice.
 *
 * n8n's Retry On Fail, or an Agent that calls the Signer again with the same
 * transaction, signs the same unsigned envelope a second time inside one run.
 * One envelope (one source, one sequence number) can be paid at most once, so
 * the Maximum Amounts budget counts it once: the second Sign of the same
 * envelope passes and the budget stays at the first debit. A different
 * envelope still counts in full (control).
 *
 * Fake n8n contexts that share one flow context and one execution id, and a
 * fake Horizon. Keys are made in memory per test.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { resetSharedSpendStore } from '../nodes/StellarSigner/executionSpend';
import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { paymentBatch } from './helpers/batchHorizon';
import { TESTNET_PASSPHRASE, walletCredential } from './helpers/signerContext';

type Json = Record<string, unknown>;

function signOnce(wallet: Json, xdr: string, flow: Json, executionId: string) {
	const destination = String(wallet.allowedDestinations);
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return xdr;
			if (name === 'submit') return false;
			return fallback;
		},
		getCredentials: async () => wallet,
		getNode: () => ({ name: 'Stellar Signer' }),
		isToolExecution: () => false,
		continueOnFail: () => true,
		getContext: (type: string) => (type === 'flow' ? flow : {}),
		getExecutionId: () => executionId,
		getExecutionContext: () => ({}),
		helpers: {
			httpRequest: fakeHorizonHttp({ passphrase: TESTNET_PASSPHRASE, accountId: destination }),
		},
	};
	return new StellarSignerV1()
		.execute.call(ctx as never)
		.then((out) => out[0]![0]!.json as Json);
}

function spentXlm(flow: Json): string | undefined {
	for (const [key, value] of Object.entries(flow)) {
		if (key.startsWith('stellarSpendByAsset:G:') && value && typeof value === 'object') {
			return (value as Record<string, string>).XLM;
		}
	}
	return undefined;
}

describe('Maximum Amounts and a retry of the same envelope', () => {
	beforeEach(() => resetSharedSpendStore());

	it('signing the same unsigned envelope twice in one run debits it once (0.6 under a cap of 1)', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const wallet = { ...walletCredential(source, destination), maxAmounts: 'XLM=1' };
		const [tx] = paymentBatch({
			source,
			destination,
			count: 1,
			amount: '0.6',
			passphrase: TESTNET_PASSPHRASE,
		});
		const flow: Json = {};
		const first = await signOnce(wallet, tx!.xdr, flow, 'run-1');
		expect(first.hash).toBe(tx!.hash);
		const second = await signOnce(wallet, tx!.xdr, flow, 'run-1');
		expect(second.error, String(second.error)).toBeUndefined();
		expect(second.hash).toBe(tx!.hash);
		expect(spentXlm(flow)).toBe('6000000');
	});

	it('control: a different envelope of 0.6 is still refused under a cap of 1', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const wallet = { ...walletCredential(source, destination), maxAmounts: 'XLM=1' };
		const txs = paymentBatch({
			source,
			destination,
			count: 2,
			amount: '0.6',
			passphrase: TESTNET_PASSPHRASE,
		});
		const flow: Json = {};
		await signOnce(wallet, txs[0]!.xdr, flow, 'run-2');
		const second = await signOnce(wallet, txs[1]!.xdr, flow, 'run-2');
		expect(String(second.error)).toMatch(/Maximum Amounts|allows up to|limit/i);
		expect(spentXlm(flow)).toBe('6000000');
	});

	it('a retry after another envelope was signed still counts that other envelope', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const wallet = { ...walletCredential(source, destination), maxAmounts: 'XLM=1' };
		const [a, b] = paymentBatch({
			source,
			destination,
			count: 2,
			amount: '0.5',
			passphrase: TESTNET_PASSPHRASE,
		});
		const flow: Json = {};
		await signOnce(wallet, a!.xdr, flow, 'run-3');
		await signOnce(wallet, b!.xdr, flow, 'run-3');
		const retryA = await signOnce(wallet, a!.xdr, flow, 'run-3');
		expect(retryA.error, String(retryA.error)).toBeUndefined();
		expect(spentXlm(flow)).toBe('10000000');
	});
});
