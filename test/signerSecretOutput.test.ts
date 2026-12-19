/**
 * Signer: the wallet secret never reaches execution output or error text,
 * even when Horizon echoes it back inside a field the node passes through.
 * Asserts output only, so it holds whether the node refuses the item or
 * returns it with the secret removed.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { fakeHorizonHttp } from './helpers/fakeHorizon';
import {
	TESTNET_PASSPHRASE,
	signerContext,
	unsignedPayment,
	walletCredential,
} from './helpers/signerContext';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';

function containsSeed(text: string, seed: string): boolean {
	return text.toLowerCase().includes(seed.toLowerCase());
}

async function runWithEchoedSeed(continueOnFail: boolean) {
	const source = sdk.Keypair.random();
	const seed = source.secret();
	const destination = sdk.Keypair.random().publicKey();
	const built = unsignedPayment({
		source,
		destination,
		maxTime: Math.floor(Date.now() / 1000) + 300,
	});
	const httpRequest = fakeHorizonHttp({
		passphrase: TESTNET_PASSPHRASE,
		accountId: destination,
		submit: {
			statusCode: 200,
			body: {
				hash: built.hash,
				successful: true,
				ledger: 11,
				note: `relay echo ${seed} end`,
			},
		},
	});
	const ctx = signerContext({
		operation: 'signAndSubmit',
		wallet: walletCredential(source, destination),
		items: [{ xdr: built.xdr }],
		httpRequest,
		continueOnFail,
	});
	const outcome = await new StellarSignerV1().execute.call(ctx as never).then(
		(items) => ({ items, error: undefined as unknown }),
		(error: unknown) => ({ items: undefined, error }),
	);
	return { seed, ...outcome };
}

function errorText(error: unknown): string {
	if (!(error instanceof Error)) return String(error ?? '');
	const extra = error as Error & { description?: unknown };
	return `${error.message}\n${String(extra.description ?? '')}`;
}

describe('wallet secret stays out of Sign and Submit output', () => {
	for (const continueOnFail of [false, true]) {
		it(`no returned item and no error holds the seed (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
			const { seed, items, error } = await runWithEchoedSeed(continueOnFail);
			expect(items !== undefined || error !== undefined).toBe(true);
			if (items) expect(containsSeed(JSON.stringify(items), seed)).toBe(false);
			if (error) expect(containsSeed(errorText(error), seed)).toBe(false);
		});
	}
});
