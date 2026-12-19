/**
 * Guards for behaviour that already holds:
 * - two smart-contract (invokeHostFunction) envelopes from the Testnet ledger
 *   decode, and their hashes match the ledger's, so Submit can look them up;
 * - a wallet Network Passphrase with a trailing space or newline signs the same
 *   transaction hash as the clean passphrase (no tx_bad_auth from a stray space).
 *
 * No network: the envelopes are saved public ledger data; keys are made in memory.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { extractMemoCheckFromXdr, hashesFromXdr } from '../transport/horizonTransport';
import contracts from './fixtures/contractEnvelopes.json' with { type: 'json' };
import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { TESTNET_PASSPHRASE, unsignedPayment, walletCredential } from './helpers/signerContext';

describe('smart-contract envelopes from the ledger', () => {
	for (const envelope of contracts.envelopes) {
		it(`decodes ${envelope.hash.slice(0, 12)} and derives the ledger hash`, () => {
			const tx = sdk.TransactionBuilder.fromXDR(envelope.envelope_xdr, contracts.network);
			const inner = tx instanceof sdk.FeeBumpTransaction ? tx.innerTransaction : tx;
			expect(inner.operations.some((op) => op.type === 'invokeHostFunction')).toBe(true);
			const { lookupHash } = hashesFromXdr(envelope.envelope_xdr, contracts.network);
			expect(lookupHash).toBe(envelope.hash);
			expect(() => extractMemoCheckFromXdr(envelope.envelope_xdr, contracts.network)).not.toThrow();
		});
	}
});

describe('wallet Network Passphrase with stray whitespace', () => {
	async function signedHash(networkPassphrase: string): Promise<{ hash: string; expected: string }> {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const { xdr, hash } = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 600,
		});
		const wallet = { ...walletCredential(source, destination), networkPassphrase };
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
			continueOnFail: () => false,
			helpers: {
				httpRequest: fakeHorizonHttp({ passphrase: TESTNET_PASSPHRASE, accountId: destination }),
			},
		};
		const out = await new StellarSignerV1().execute.call(ctx as never);
		return { hash: String(out[0]![0]!.json.hash), expected: hash };
	}

	for (const [label, suffix] of [
		['a trailing space', ' '],
		['a trailing newline', '\n'],
		['no extra character', ''],
	] as const) {
		it(`signs the Testnet hash with ${label}`, async () => {
			const { hash, expected } = await signedHash(`${TESTNET_PASSPHRASE}${suffix}`);
			expect(hash).toBe(expected);
		});
	}
});
