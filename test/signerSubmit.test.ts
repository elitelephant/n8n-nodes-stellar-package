/**
 * Signer › Submit through fake Horizon (closed outcomes + pin + no wallet secret).
 */
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { isContinueFailErrorShape } from '../nodes/helpers/continueFailError';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import * as sdk from '@stellar/stellar-sdk/base';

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
		const node = new StellarSignerV1();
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
		const node = new StellarSignerV1();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/network/i);
			return true;
		});
	});

	it('F28: continueOnFail duplicate uses continueFail shape (no top-level result spread)', async () => {
		const built = buildSignedPayment();
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			submit: {
				statusCode: 409,
				body: { title: 'Transaction already submitted' },
			},
			lookupByHash: {
				[built.hash]: {
					statusCode: 200,
					body: { hash: built.hash, successful: true, ledger: 42 },
				},
			},
		});
		const ctx = createSubmitCtx({
			xdr: built.xdr,
			hash: built.hash,
			httpRequest,
			continueOnFail: true,
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(isContinueFailErrorShape(json)).toBe(true);
		expect(String(json.error)).toMatch(/already on ledger|duplicate/i);
		expect((json.details as Record<string, unknown>)?.kind).toBe('duplicate');
		expect((json.details as Record<string, unknown>)?.hash).toBe(built.hash);
		expect(json).not.toHaveProperty('settled');
		expect(json).not.toHaveProperty('submit');
		expect(json).not.toHaveProperty('alreadyOnLedger');
	});

	it('F28: continueOnFail rejected submit uses continueFail shape', async () => {
		const built = buildSignedPayment();
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			submit: {
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: {
						result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] },
					},
				},
			},
		});
		const ctx = createSubmitCtx({ xdr: built.xdr, httpRequest, continueOnFail: true });
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(isContinueFailErrorShape(json)).toBe(true);
		expect(String(json.error)).toMatch(/rejected|op_underfunded|tx_failed/i);
		expect((json.details as Record<string, unknown>)?.kind).toBeTruthy();
		expect(json).not.toHaveProperty('settled');
		expect(json).not.toHaveProperty('submit');
	});

	it(
		'F28: continueOnFail unsettled uses continueFail shape with hash under details',
		async () => {
			const built = buildSignedPayment();
			const httpRequest = fakeHorizonHttp({
				passphrase: PASSPHRASE,
				submit: { statusCode: 504, body: { title: 'Timeout' } },
				lookupByHash: {
					[built.hash]: { statusCode: 404, body: { status: 404 } },
				},
			});
			const ctx = createSubmitCtx({
				xdr: built.xdr,
				hash: built.hash,
				httpRequest,
				continueOnFail: true,
			});
			const node = new StellarSignerV1();
			const out = await node.execute.call(ctx as never);
			const json = out[0][0].json as Record<string, unknown>;
			expect(isContinueFailErrorShape(json)).toBe(true);
			expect(String(json.error)).toMatch(/did not settle|may have been paid/i);
			expect(String((json.details as Record<string, unknown>)?.hash ?? '')).toBe(built.hash);
			expect(json).not.toHaveProperty('settled');
			expect(json).not.toHaveProperty('lookup');
		},
		20_000,
	);
});
