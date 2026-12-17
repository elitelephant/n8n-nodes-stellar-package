/**
 * Signer: Sign with the Submit toggle off runs with a wallet-only credential
 * (no Stellar API credential selected). Nothing here fetches the API
 * credential, so the run needs no second credential slot.
 *
 * Keys are generated in memory per test and never stored.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarSigner } from '../nodes/StellarSigner/StellarSigner.node';
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

describe('Signer credentials per operation', () => {
	it('signs with Submit off when only the wallet credential is set, and sends nothing to Horizon', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const built = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 3000,
		});
		const http = scriptedHorizon({ passphrase: TESTNET, accounts: [destination] });
		const wallet = walletCredential(source, destination);
		const ctx = {
			...signerContext({
				operation: 'sign',
				wallet,
				items: [{ xdr: built.xdr }],
				httpRequest: http,
				parameters: { submit: false },
			}),
			// Wallet only: any other credential name is not set on the node.
			getCredentials: async (name: string) => {
				if (name === 'stellarWalletApi') return wallet;
				throw new Error(`no credential ${name}`);
			},
		};

		const out = await new StellarSigner().execute.call(ctx as never);

		expect(typeof (out[0]![0]!.json as { signedXdr?: unknown }).signedXdr).toBe('string');
		expect(http.posts().length).toBe(0);
	});
});
