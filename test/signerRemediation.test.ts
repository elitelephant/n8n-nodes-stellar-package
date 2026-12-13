/**
 * WS2 edge gates: SEP-29 order spy, multi-item cupo, path abuse, op.source,
 * Build pin/minTime, Sign future minTime, submit-fail keeps signedXdr.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	checkPolicy,
	policyTransactionFromDecoded,
	MIN_TIME_FUTURE_SLACK_SECONDS,
	BUILD_MIN_TIME_SLACK_SECONDS,
} = require(join(root, 'dist/nodes/StellarSigner/checkPolicy.js')) as typeof import('../nodes/StellarSigner/checkPolicy');

const { parsePolicyFields } = require(join(
	root,
	'dist/nodes/StellarSigner/policyParse.js',
)) as typeof import('../nodes/StellarSigner/policyParse');

const {
	dryCheckWithinPolicy,
	commitAndSign,
	publicKeyFromSecretSeed,
} = require(join(
	root,
	'dist/nodes/StellarSigner/signWithinPolicy.js',
)) as typeof import('../nodes/StellarSigner/signWithinPolicy');

const { MIN_TIME_SLACK_SECONDS } = require(join(
	root,
	'dist/transport/minTimeSlack.js',
)) as typeof import('../transport/minTimeSlack');

const { StellarSigner } = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const { buildPayment } = require(join(
	root,
	'dist/transport/buildPayment.js',
)) as typeof import('../transport/buildPayment');

const { HorizonTransport } = require(join(
	root,
	'dist/transport/horizonTransport.js',
)) as typeof import('../transport/horizonTransport');

const bundled = require(join(root, 'dist/bundled/stellar-base.js')) as typeof import('@stellar/stellar-sdk/base');
const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const NOW = Math.floor(Date.now() / 1000);
const FUTURE = NOW + 300;

function policyFor(
	dest: string,
	opts: { maxAmounts?: string; allowedOperations?: string; allowedAssets?: string } = {},
) {
	const parsed = parsePolicyFields({
		maxAmounts: opts.maxAmounts ?? 'XLM=10',
		allowedDestinations: dest,
		allowedOperations: opts.allowedOperations ?? 'payment',
		allowedAssets: opts.allowedAssets ?? 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	});
	if (!parsed.ok) throw new Error('policy');
	return parsed.policy;
}

function buildPaymentXdr(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	minTime?: number;
	maxTime?: number;
	opSource?: string;
	memo?: ReturnType<typeof sdk.Memo.text>;
}): { xdr: string; hash: string } {
	const account = new sdk.Account(opts.source.publicKey(), '10');
	let builder = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: {
			minTime: opts.minTime ?? 0,
			maxTime: opts.maxTime ?? FUTURE,
		},
	}).addOperation(
		sdk.Operation.payment({
			destination: opts.destination,
			asset: sdk.Asset.native(),
			amount: opts.amount,
			...(opts.opSource ? { source: opts.opSource } : {}),
		}),
	);
	if (opts.memo) {
		builder = builder.addMemo(opts.memo) as typeof builder;
	}
	const tx = builder.build();
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

function createSignCtx(opts: {
	wallet: Record<string, unknown>;
	items: Array<{ xdr: string }>;
	continueOnFail?: boolean;
	httpRequest: ReturnType<typeof fakeHorizonHttp>;
	submit?: boolean;
}) {
	const node = { name: 'Stellar Signer' };
	return {
		getInputData: () => opts.items.map(() => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return opts.items[itemIndex]?.xdr ?? '';
			if (name === 'submit') return opts.submit === true;
			if (name === 'transactionHash') return '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected ${name}`);
		},
		getCredentials: vi.fn(async () => opts.wallet),
		getNode: () => node,
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest: opts.httpRequest },
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('WS2: Sign order spy (SEP-29 before secret/sign)', () => {
	it('fails the gate if Keypair.fromSecret runs before SEP-29 HTTP', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({ source, destination: dest, amount: '1' });

		const order: string[] = [];
		const fromSecret = bundled.Keypair.fromSecret.bind(bundled.Keypair);
		vi.spyOn(bundled.Keypair, 'fromSecret').mockImplementation((secret: string) => {
			order.push('secret');
			return fromSecret(secret);
		});

		const timedHttp = vi.fn(async (req: Record<string, unknown>) => {
			const url = String(req.url ?? '');
			const method = String(req.method ?? 'GET').toUpperCase();
			if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
				order.push('pin');
				return { network_passphrase: PASSPHRASE };
			}
			if (method === 'GET' && url.includes(`/accounts/${dest}`)) {
				order.push('sep29');
				return {
					id: dest,
					account_id: dest,
					data: { 'config.memo_required': 'MQ==' },
					data_attr: { 'config.memo_required': 'MQ==' },
				};
			}
			throw new Error(`unexpected http ${method} ${url}`);
		});

		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: built.xdr }],
			httpRequest: timedHttp as never,
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/memo_required|SEP-29|requires a memo/i);
			return true;
		});

		expect(order).toContain('sep29');
		expect(order).not.toContain('secret');
	});

	it('dryCheck does not mutate spentByAsset; commitAndSign does after sign', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({ source, destination: dest, amount: '3' });
		const spent = new Map<string, bigint>([['XLM', 0n]]);
		const policy = policyFor(dest);

		const dry = dryCheckWithinPolicy({
			unsignedXdr: built.xdr,
			networkPassphrase: PASSPHRASE,
			policy,
			spentByAsset: spent,
			nowSeconds: NOW,
		});
		expect(dry.ok).toBe(true);
		expect(spent.get('XLM')).toBe(0n);

		if (!dry.ok) return;
		const signed = commitAndSign({
			decoded: dry.decoded,
			policyTx: dry.policyTx,
			secretKey: source.secret(),
			policy,
			spentByAsset: spent,
			nowSeconds: NOW,
		});
		expect(signed.ok).toBe(true);
		expect(spent.get('XLM')).toBeGreaterThan(0n);
	});
});

describe('WS2: multi-item SEP-29 fail does not burn item1 budget', () => {
	it('item0 SEP-29 refuse leaves full cupo for item1', async () => {
		const source = sdk.Keypair.random();
		const destMemo = sdk.Keypair.random().publicKey();
		const destOk = sdk.Keypair.random().publicKey();
		const a = buildPaymentXdr({ source, destination: destMemo, amount: '6' });
		const b = buildPaymentXdr({ source, destination: destOk, amount: '6' });

		const httpRequest = vi.fn(async (req: Record<string, unknown>) => {
			const url = String(req.url ?? '');
			const method = String(req.method ?? 'GET').toUpperCase();
			if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
				return { network_passphrase: PASSPHRASE };
			}
			if (method === 'GET' && url.includes(`/accounts/${destMemo}`)) {
				return {
					id: destMemo,
					account_id: destMemo,
					data: { 'config.memo_required': 'MQ==' },
					data_attr: { 'config.memo_required': 'MQ==' },
				};
			}
			if (method === 'GET' && url.includes(`/accounts/${destOk}`)) {
				return { id: destOk, account_id: destOk, data: {}, data_attr: {} };
			}
			throw new Error(`unexpected http ${method} ${url}`);
		});

		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: `${destMemo}\n${destOk}`,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: a.xdr }, { xdr: b.xdr }],
			continueOnFail: true,
			httpRequest: httpRequest as never,
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const rows = out[0];
		expect(rows).toHaveLength(2);
		expect(rows[0].json).toMatchObject({ details: expect.objectContaining({ refused: true }) });
		expect(rows[0].json).not.toHaveProperty('signedXdr');
		expect(rows[1].json).toMatchObject({ refused: false });
		expect(typeof (rows[1].json as { signedXdr?: string }).signedXdr).toBe('string');
	});
});

describe('WS2: path payment rules', () => {
	it('refuses StrictSend when destAsset differs from send asset (destMin is not a cap)', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const issuer = sdk.Keypair.random().publicKey();
		const usdc = new sdk.Asset('USDC', issuer);
		const account = new sdk.Account(source.publicKey(), '1');
		const xdr = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: PASSPHRASE,
			timebounds: { minTime: 0, maxTime: FUTURE },
		})
			.addOperation(
				sdk.Operation.pathPaymentStrictSend({
					sendAsset: sdk.Asset.native(),
					sendAmount: '1',
					destination: dest,
					destAsset: usdc,
					destMin: '0.5',
					path: [],
				}),
			)
			.build()
			.toXDR();
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE) as never,
		);
		const policy = policyFor(dest, {
			maxAmounts: `XLM=10\nUSDC:${issuer}=100`,
			allowedOperations: 'pathPaymentStrictSend',
			allowedAssets: `XLM\nUSDC:${issuer}`,
		});
		const violation = checkPolicy(policy, tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/cannot be capped|pathPaymentStrictSend/i);
		expect(violation?.description ?? '').toMatch(/destMin is a minimum floor|not a maximum/i);
	});

	it('refuses StrictReceive when destAmount exceeds maxAmounts[destAsset]', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const issuer = sdk.Keypair.random().publicKey();
		const usdc = new sdk.Asset('USDC', issuer);
		const account = new sdk.Account(source.publicKey(), '1');
		const xdr = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: PASSPHRASE,
			timebounds: { minTime: 0, maxTime: FUTURE },
		})
			.addOperation(
				sdk.Operation.pathPaymentStrictReceive({
					sendAsset: sdk.Asset.native(),
					sendMax: '1',
					destination: dest,
					destAsset: usdc,
					destAmount: '50',
					path: [],
				}),
			)
			.build()
			.toXDR();
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE) as never,
		);
		const policy = policyFor(dest, {
			maxAmounts: `XLM=10\nUSDC:${issuer}=10`,
			allowedOperations: 'pathPaymentStrictReceive',
			allowedAssets: `XLM\nUSDC:${issuer}`,
		});
		const violation = checkPolicy(policy, tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/more than 'Maximum Amounts'|exceeds 'Maximum Amounts'/);
	});

	it('same-asset StrictReceive does not double-count sendMax + destAmount', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const account = new sdk.Account(source.publicKey(), '1');
		const xdr = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: PASSPHRASE,
			timebounds: { minTime: 0, maxTime: FUTURE },
		})
			.addOperation(
				sdk.Operation.pathPaymentStrictReceive({
					sendAsset: sdk.Asset.native(),
					sendMax: '6',
					destination: dest,
					destAsset: sdk.Asset.native(),
					destAmount: '5',
					path: [],
				}),
			)
			.build()
			.toXDR();
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE) as never,
		);
		const spent = new Map<string, bigint>();
		const violation = checkPolicy(policyFor(dest, {
			maxAmounts: 'XLM=10',
			allowedOperations: 'pathPaymentStrictReceive',
		}), tx, { spentByAsset: spent, nowSeconds: NOW });
		expect(violation).toBeUndefined();
		// Only sendMax (6) counted once — not 6+5.
		expect(spent.get('XLM')).toBe(60_000_000n);
	});
});

describe('WS2: op.source and minTime', () => {
	it('refuses when op.source differs from envelope/wallet source', () => {
		const source = sdk.Keypair.random();
		const other = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({
			source,
			destination: dest,
			amount: '1',
			opSource: other.publicKey(),
		});
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(built.xdr, PASSPHRASE) as never,
		);
		const violation = checkPolicy(policyFor(dest), tx, {
			nowSeconds: NOW,
			walletPublicKey: source.publicKey(),
		});
		expect(violation?.message).toMatch(/source is not the wallet/i);
	});

	it('refuses Sign when minTime is too far in the future', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({
			source,
			destination: dest,
			amount: '1',
			minTime: NOW + MIN_TIME_FUTURE_SLACK_SECONDS + 120,
			maxTime: NOW + 600,
		});
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(built.xdr, PASSPHRASE) as never,
		);
		const violation = checkPolicy(policyFor(dest), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/minTime is too far in the future/i);
	});
});

describe('WS2: Build pin + minTime slack constant', () => {
	it('BUILD_MIN_TIME_SLACK_SECONDS is 60', () => {
		expect(MIN_TIME_SLACK_SECONDS).toBe(60);
		expect(BUILD_MIN_TIME_SLACK_SECONDS).toBe(MIN_TIME_SLACK_SECONDS);
		expect(MIN_TIME_FUTURE_SLACK_SECONDS).toBe(MIN_TIME_SLACK_SECONDS);
	});

	it('Build pin mismatch refuses before accounts', async () => {
		const source = sdk.Keypair.random().publicKey();
		const dest = sdk.Keypair.random().publicKey();
		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const url = String(opts.url ?? '');
			const path = url.replace(/^https?:\/\/[^/]+\/?/, '');
			if (path === '' || path === '/') {
				return { network_passphrase: sdk.Networks.PUBLIC };
			}
			throw new Error(`should not reach ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: source,
				destination: dest,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'network_mismatch' });
	});
});

describe('WS2: dry walletPublicKey before Keypair.fromSecret', () => {
	it('refuses wrong tx.source in dry without Keypair.fromSecret', async () => {
		const wallet = sdk.Keypair.random();
		const foreign = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({ source: foreign, destination: dest, amount: '1' });

		const order: string[] = [];
		const fromSecret = bundled.Keypair.fromSecret.bind(bundled.Keypair);
		vi.spyOn(bundled.Keypair, 'fromSecret').mockImplementation((secret: string) => {
			order.push('secret');
			return fromSecret(secret);
		});

		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
		});

		const ctx = createSignCtx({
			wallet: {
				secretKey: wallet.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: built.xdr }],
			httpRequest,
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/source is not the wallet/i);
			return true;
		});
		expect(order).not.toContain('secret');
		expect(publicKeyFromSecretSeed(wallet.secret())).toBe(wallet.publicKey());
	});
});

describe('WS2: submit fail still returns signedXdr', () => {
	it('Sign+Submit continueOnFail returns signedXdr with submit error', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({ source, destination: dest, amount: '1' });

		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			submit: {
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: { result_codes: { transaction: 'tx_failed' } },
				},
			},
		});

		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: built.xdr }],
			submit: true,
			continueOnFail: true,
			httpRequest,
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(typeof ((json.details as any)?.signedXdr ?? json.signedXdr)).toBe('string');
		expect(String(((json.details as any)?.signedXdr ?? json.signedXdr) as string).length).toBeGreaterThan(50);
		expect([false, null]).toContain((json.details as any)?.submitted ?? json.submitted);
		expect(String(json.error ?? '')).toMatch(/submit|settle|failed|tx_failed/i);
		expect(JSON.stringify(json)).not.toContain(source.secret());
	});

	it('Sign+Submit throw attaches signedXdr on NodeApiError body', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPaymentXdr({ source, destination: dest, amount: '1' });

		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			submit: {
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: { result_codes: { transaction: 'tx_failed' } },
				},
			},
		});

		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: built.xdr }],
			submit: true,
			continueOnFail: false,
			httpRequest,
		});

		const node = new StellarSigner();
		let caught: unknown;
		try {
			await node.execute.call(ctx as never);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeDefined();
		const err = caught as {
			name?: string;
			message?: string;
			description?: string;
			errorResponse?: { body?: { signedXdr?: string; hash?: string } };
		};
		expect(err.name).toMatch(/NodeApiError|NodeOperationError/);
		const bodyXdr = err.errorResponse?.body?.signedXdr;
		expect(typeof bodyXdr).toBe('string');
		expect(String(bodyXdr).length).toBeGreaterThan(50);
		expect(typeof err.errorResponse?.body?.hash).toBe('string');
		expect(String(err.description ?? '')).toMatch(/signedXdr in error body/i);
		expect(JSON.stringify(caught)).not.toContain(source.secret());
	});
});
