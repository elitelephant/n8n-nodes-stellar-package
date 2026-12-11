/**
 * Signer › Submit through fake Horizon (closed outcomes + pin + no wallet secret).
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { StellarSigner } = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const FUTURE = Math.floor(Date.now() / 1000) + 300;

function buildSignedPayment(): { xdr: string; hash: string; secret: string } {
	const source = sdk.Keypair.random();
	const dest = sdk.Keypair.random().publicKey();
	const account = new sdk.Account(source.publicKey(), '10');
	const tx = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: FUTURE },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: dest,
				asset: sdk.Asset.native(),
				amount: '1',
			}),
		)
		.addMemo(sdk.Memo.text('SUB'))
		.build();
	tx.sign(source);
	return {
		xdr: tx.toXDR(),
		hash: Buffer.from(tx.hash()).toString('hex'),
		secret: source.secret(),
	};
}

function createSubmitCtx(opts: {
	xdr: string;
	hash?: string;
	httpRequest: ReturnType<typeof fakeHorizonHttp>;
	continueOnFail?: boolean;
}) {
	const node = { name: 'Stellar Signer' };
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (name === 'operation') return 'submit';
			if (name === 'transactionXdr') return opts.xdr;
			if (name === 'transactionHash') return opts.hash ?? '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected ${name}`);
		},
		getCredentials: vi.fn(async (name: string) => {
			if (name === 'stellarApi') {
				return {
					horizonUrl: 'https://horizon-testnet.stellar.org',
					networkPassphrase: PASSPHRASE,
				};
			}
			throw new Error(`unexpected credential ${name}`);
		}),
		getNode: () => node,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest: opts.httpRequest },
	};
}

describe('Signer Submit (fake Horizon)', () => {
	it('settles success without touching a wallet secret', async () => {
		const built = buildSignedPayment();
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			submit: {
				statusCode: 200,
				body: { hash: built.hash, successful: true, ledger: 1 },
			},
		});
		const ctx = createSubmitCtx({ xdr: built.xdr, httpRequest });
		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json).toMatchObject({ settled: true });
		expect(JSON.stringify(json)).not.toContain(built.secret);
		expect(ctx.getCredentials).toHaveBeenCalledWith('stellarApi');
		expect(ctx.getCredentials).not.toHaveBeenCalledWith('stellarWalletApi');
	});

	it('refuses submit when Horizon network does not match stellarApi', async () => {
		const built = buildSignedPayment();
		const httpRequest = fakeHorizonHttp({
			passphrase: sdk.Networks.PUBLIC,
		});
		const ctx = createSubmitCtx({ xdr: built.xdr, httpRequest });
		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/network/i);
			return true;
		});
	});
});
