/**
 * Submit sends an envelope only to the network it was signed for.
 *
 * Signatures cover the transaction hash, and the hash includes the network
 * passphrase. Before it posts, Submit checks each signature whose hint
 * matches the transaction source (or an operation source) against the hash
 * made with the Stellar API credential's passphrase. A signature that does
 * not match means the envelope was signed for another network: Submit refuses
 * and sends nothing. A signature from a key the envelope does not name cannot
 * be checked, so it is left to the network.
 *
 * Sign, Sign with Submit to Horizon on, and Sign and Submit read only the
 * wallet credential: an API credential for another network cannot change
 * where they pay.
 *
 * Fake Horizon only; keys are generated in memory.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { HorizonTransport } from '../transport/horizonTransport';
import { HorizonTransportError } from '../transport/types';
import { PUBLIC, TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

const MAINNET_HORIZON = 'https://horizon.stellar.org';
const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';

function signedPayment(opts: {
	source: sdk.Keypair;
	destination: string;
	signers: sdk.Keypair[];
	passphrase?: string;
}): sdk.Transaction {
	const tx = new sdk.TransactionBuilder(new sdk.Account(opts.source.publicKey(), '9'), {
		fee: '100',
		networkPassphrase: opts.passphrase ?? TESTNET,
		timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 3000 },
	})
		.addOperation(
			sdk.Operation.payment({ destination: opts.destination, asset: sdk.Asset.native(), amount: '1' }),
		)
		.build();
	for (const kp of opts.signers) tx.sign(kp);
	return tx;
}

const hashOf = (tx: { hash: () => Buffer }) => Buffer.from(tx.hash()).toString('hex');

const DESTINATION = sdk.Keypair.random().publicKey();

async function submitThrough(apiPassphrase: string, xdr: string, submits: Array<{ statusCode: number; body: unknown }>) {
	const destination = DESTINATION;
	const http = scriptedHorizon({ passphrase: apiPassphrase, accounts: [destination], submits });
	const api = {
		horizonUrl: apiPassphrase === PUBLIC ? MAINNET_HORIZON : TESTNET_HORIZON,
		networkPassphrase: apiPassphrase,
	};
	const ctx = {
		...signerContext({ operation: 'submit', wallet: {}, items: [{ xdr }], httpRequest: http, continueOnFail: true }),
		getCredentials: vi.fn(async (name: string) => {
			if (name === 'stellarApi') return api;
			throw new Error(`Node does not have any credentials set for "${name}"`);
		}),
	};
	const out = await new StellarSignerV1().execute.call(ctx as never);
	return { json: out[0]![0]!.json as Record<string, unknown>, http };
}

describe('Submit refuses an envelope signed for another network', () => {
	it('a Testnet-signed envelope with a public-network API credential: refused, nothing posted', async () => {
		const source = sdk.Keypair.random();
		const tx = signedPayment({ source, destination: DESTINATION, signers: [source] });
		const { json, http } = await submitThrough(PUBLIC, tx.toXDR(), [
			{ statusCode: 200, body: { successful: true, hash: 'x' } },
		]);
		expect(String(json.error)).toMatch(/signed for a different network/i);
		expect(http.posts()).toHaveLength(0);
		expect(JSON.stringify(json)).not.toContain(PUBLIC);
		expect(JSON.stringify(json)).not.toContain(TESTNET);
	});

	it('the same envelope with a Testnet API credential is submitted', async () => {
		const source = sdk.Keypair.random();
		const tx = signedPayment({ source, destination: DESTINATION, signers: [source] });
		const hash = hashOf(tx);
		const { json, http } = await submitThrough(TESTNET, tx.toXDR(), [
			{ statusCode: 200, body: { successful: true, hash, ledger: 7 } },
		]);
		expect(http.posts()).toHaveLength(1);
		expect(JSON.stringify(json)).toContain(hash);
		expect(String(json.error ?? '')).not.toMatch(/different network/i);
	});

	it('a fee-bump whose inner transaction was signed on Testnet: refused on the public network, sent on Testnet', async () => {
		const source = sdk.Keypair.random();
		const feeSource = sdk.Keypair.random();
		const inner = signedPayment({ source, destination: DESTINATION, signers: [source] });
		const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(feeSource, '200', inner, TESTNET);
		bump.sign(feeSource);

		const refused = await submitThrough(PUBLIC, bump.toXDR(), [
			{ statusCode: 200, body: { successful: true, hash: 'x' } },
		]);
		expect(String(refused.json.error)).toMatch(/signed for a different network/i);
		expect(refused.http.posts()).toHaveLength(0);

		const sent = await submitThrough(TESTNET, bump.toXDR(), [
			{ statusCode: 200, body: { successful: true, hash: hashOf(bump), ledger: 9 } },
		]);
		expect(sent.http.posts()).toHaveLength(1);
		expect(String(sent.json.error ?? '')).not.toMatch(/different network/i);
	});

	it('a signature from a key the envelope does not name is not judged here', async () => {
		const source = sdk.Keypair.random();
		const extraSigner = sdk.Keypair.random();
		const tx = signedPayment({
			source,
			destination: DESTINATION,
			signers: [extraSigner],
		});
		const { json, http } = await submitThrough(PUBLIC, tx.toXDR(), [
			{ statusCode: 400, body: { extras: { result_codes: { transaction: 'tx_bad_auth' } } } },
		]);
		expect(http.posts()).toHaveLength(1);
		expect(String(json.error ?? '')).not.toMatch(/different network/i);
	});

	it('an unsigned envelope is not judged here either', async () => {
		const source = sdk.Keypair.random();
		const tx = signedPayment({ source, destination: DESTINATION, signers: [] });
		const { http } = await submitThrough(PUBLIC, tx.toXDR(), [
			{ statusCode: 400, body: { extras: { result_codes: { transaction: 'tx_bad_auth' } } } },
		]);
		expect(http.posts()).toHaveLength(1);
	});

	it('the transport refuses before any POST on every submit path', async () => {
		const source = sdk.Keypair.random();
		const tx = signedPayment({ source, destination: DESTINATION, signers: [source] });
		const http = scriptedHorizon({ passphrase: PUBLIC, submits: [{ statusCode: 200, body: {} }] });
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: MAINNET_HORIZON });
		const caught = await transport
			.submitAndResolve(tx.toXDR(), { networkPassphrase: PUBLIC, skipMemoRequiredCheck: true })
			.catch((e: unknown) => e);
		expect(caught).toBeInstanceOf(HorizonTransportError);
		expect((caught as HorizonTransportError).kind).toBe('network_mismatch');
		expect(http.posts()).toHaveLength(0);
	});
});

describe('Sign never reads the Stellar API credential', () => {
	it.each([
		{ label: 'Sign', operation: 'sign' as const, parameters: { submit: false }, posts: 0 },
		{ label: 'Sign with Submit to Horizon on', operation: 'sign' as const, parameters: { submit: true }, posts: 1 },
		{ label: 'Sign and Submit', operation: 'signAndSubmit' as const, parameters: {}, posts: 1 },
	])(
		'$label with a public-network API credential also set: pays through the Testnet wallet only',
		async ({ operation, parameters, posts }) => {
			const source = sdk.Keypair.random();
			const destination = sdk.Keypair.random().publicKey();
			const built = unsignedPayment({ source, destination, maxTime: Math.floor(Date.now() / 1000) + 3000 });
			const http = scriptedHorizon({
				passphrase: TESTNET,
				accounts: [destination],
				submits: [{ statusCode: 200, body: { successful: true, hash: built.hash, ledger: 7 } }],
			});
			const wallet = walletCredential(source, destination);
			const getCredentials = vi.fn(async (name: string) =>
				name === 'stellarApi'
					? { horizonUrl: MAINNET_HORIZON, networkPassphrase: PUBLIC }
					: wallet,
			);
			const ctx = {
				...signerContext({ operation, wallet, items: [{ xdr: built.xdr }], httpRequest: http, parameters }),
				getCredentials,
			};
			const out = await new StellarSignerV1().execute.call(ctx as never);
			const json = out[0]![0]!.json as Record<string, unknown>;
			expect(typeof json.signedXdr).toBe('string');
			expect(json.networkPassphrase).toBe(TESTNET);
			expect(getCredentials.mock.calls.filter((c) => c[0] === 'stellarApi')).toHaveLength(0);
			expect(http.posts()).toHaveLength(posts);
			expect(http.log.every((r) => r.url.startsWith(TESTNET_HORIZON))).toBe(true);
		},
	);
});
