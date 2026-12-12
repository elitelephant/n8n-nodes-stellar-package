/**
 * Lote 4 CI: within-policy sign, parity vs unbundled SDK, over-limit reject, submit fake Horizon, no-leak.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { StellarSigner, policyFieldsFromWalletCredential } = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const { WHY } = require(join(
	root,
	'dist/nodes/StellarSigner/policyGuard.js',
)) as typeof import('../nodes/StellarSigner/policyGuard');

const { signWithinPolicy } = require(join(
	root,
	'dist/nodes/StellarSigner/signWithinPolicy.js',
)) as typeof import('../nodes/StellarSigner/signWithinPolicy');

const { parsePolicyFields } = require(join(
	root,
	'dist/nodes/StellarSigner/policyParse.js',
)) as typeof import('../nodes/StellarSigner/policyParse');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');
const bundled = require(join(root, 'dist/bundled/stellar-base.js')) as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const FUTURE = Math.floor(Date.now() / 1000) + 3600;

function buildUnsignedPayment(opts: {
	sourceSecret: string;
	destination: string;
	amount: string;
	fee?: string;
	maxTime?: number;
}): { xdr: string; hash: string; sourcePublic: string } {
	const source = sdk.Keypair.fromSecret(opts.sourceSecret);
	const account = new sdk.Account(source.publicKey(), '10');
	const tx = new sdk.TransactionBuilder(account, {
		fee: opts.fee ?? '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime ?? FUTURE },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: opts.destination,
				asset: sdk.Asset.native(),
				amount: opts.amount,
			}),
		)
		.build();
	return {
		xdr: tx.toXDR(),
		hash: Buffer.from(tx.hash()).toString('hex'),
		sourcePublic: source.publicKey(),
	};
}

type MockOpts = {
	wallet: Record<string, unknown>;
	transactionXdr: string;
	submit?: boolean;
	continueOnFail?: boolean;
	nodeName?: string;
	isToolExecution?: boolean;
	httpRequest?: (opts: Record<string, unknown>) => Promise<unknown>;
};

/** Horizon root pin + optional account SEP-29 stub (Sign always pins before return). */
function horizonPinMock(opts: {
	passphrase?: string;
	accountId?: string;
	memoRequired?: boolean;
	onOther?: (method: string, url: string) => Promise<unknown>;
}) {
	const passphrase = opts.passphrase ?? PASSPHRASE;
	return vi.fn(async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();
		if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
			return { network_passphrase: passphrase };
		}
		if (opts.accountId && method === 'GET' && url.includes(`/accounts/${opts.accountId}`)) {
			const flag = opts.memoRequired ? { 'config.memo_required': 'MQ==' } : {};
			return {
				id: opts.accountId,
				account_id: opts.accountId,
				data: flag,
				data_attr: flag,
			};
		}
		if (opts.onOther) return opts.onOther(method, url);
		throw new Error(`unexpected http ${method} ${url}`);
	});
}

function createSignMock(opts: MockOpts) {
	const node = { name: opts.nodeName ?? 'Stellar Signer' };
	const httpRequest =
		opts.httpRequest ??
		vi.fn(async () => {
			throw new Error('httpRequest must not run unless Horizon mock is provided');
		});

	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return opts.transactionXdr;
			if (name === 'submit') return opts.submit === true;
			if (name === 'transactionHash') return '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials: vi.fn(async (name: string) => {
			if (name === 'stellarWalletApi') return opts.wallet;
			throw new Error(`unexpected credential ${name}`);
		}),
		getNode: () => node,
		isToolExecution: () => opts.isToolExecution === true,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest },
	};

	return { ctx, httpRequest };
}

describe('signWithinPolicy parity (bundled vs unbundled)', () => {
	it('signs the same hash and verifies with unbundled SDK', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1.25',
		});

		const policyResult = parsePolicyFields({
			maxAmounts: 'XLM=10',
			allowedDestinations: dest,
			allowedOperations: 'payment',
			allowedAssets: 'XLM',
			maxFee: 1000,
			allowMessageSigning: false,
		});
		expect(policyResult.ok).toBe(true);
		if (!policyResult.ok) return;

		const signed = signWithinPolicy({
			unsignedXdr: built.xdr,
			networkPassphrase: PASSPHRASE,
			secretKey: source.secret(),
			policy: policyResult.policy,
		});
		expect(signed.ok).toBe(true);
		if (!signed.ok) return;

		expect(signed.hash).toBe(built.hash);
		expect(signed.publicKey).toBe(source.publicKey());
		expect(JSON.stringify(signed)).not.toContain(source.secret());

		const fromBundled = bundled.TransactionBuilder.fromXDR(
			signed.signedXdr,
			PASSPHRASE,
		) as { hash: () => Buffer; signatures: unknown[] };
		const fromUnbundled = sdk.TransactionBuilder.fromXDR(signed.signedXdr, PASSPHRASE) as {
			hash: () => Buffer;
			signatures: unknown[];
		};
		expect(Buffer.from(fromBundled.hash()).toString('hex')).toBe(built.hash);
		expect(Buffer.from(fromUnbundled.hash()).toString('hex')).toBe(built.hash);
		expect(fromBundled.signatures.length).toBe(1);
		expect(fromUnbundled.signatures.length).toBe(1);
	});

	it('rejects over-amount before signing', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '99',
		});
		const policyResult = parsePolicyFields({
			maxAmounts: 'XLM=1',
			allowedDestinations: dest,
			allowedOperations: 'payment',
			maxFee: 1000,
			allowMessageSigning: false,
		});
		expect(policyResult.ok).toBe(true);
		if (!policyResult.ok) return;

		const signed = signWithinPolicy({
			unsignedXdr: built.xdr,
			networkPassphrase: PASSPHRASE,
			secretKey: source.secret(),
			policy: policyResult.policy,
		});
		expect(signed.ok).toBe(false);
		if (signed.ok) return;
		expect(signed.kind).toBe('policy');
		expect(JSON.stringify(signed)).not.toContain(source.secret());
	});
});

describe('Signer Sign execute (within policy + refuse + no-leak)', () => {
	it('refuses incomplete policy before reading usable XDR (still no secret leak)', async () => {
		const secretKey = sdk.Keypair.random().secret();
		const { ctx } = createSignMock({
			wallet: {
				secretKey,
				maxAmounts: '',
				allowedDestinations: '',
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
				allowMessageSigning: false,
			},
			transactionXdr: 'not-used-on-refuse',
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toMatchObject({
			message: WHY.incompletePolicy,
		});
	});

	it('signs within-policy XLM and never emits secretKey', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '2',
		});
		const httpRequest = horizonPinMock({ accountId: dest });
		const { ctx } = createSignMock({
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
			transactionXdr: built.xdr,
			submit: false,
			httpRequest,
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json.hash).toBe(built.hash);
		expect(json.publicKey).toBe(source.publicKey());
		expect(typeof json.signedXdr).toBe('string');
		expect(json.submitted).toBe(false);
		expect(json).not.toHaveProperty('secretKey');
		expect(JSON.stringify(json)).not.toContain(source.secret());
		expect(policyFieldsFromWalletCredential({ secretKey: source.secret() })).not.toHaveProperty(
			'secretKey',
		);
		expect(httpRequest).toHaveBeenCalled();
	});

	it('rejects bad destination via NodeOperationError (policy)', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const other = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
		});
		const { ctx } = createSignMock({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: other,
				allowedOperations: 'payment',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			transactionXdr: built.xdr,
			httpRequest: horizonPinMock({}),
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/Allowed Destinations/);
			expect(message).not.toContain(source.secret());
			return true;
		});
	});

	it('rejects open-ended maxTime 0 before signing', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
			maxTime: 0,
		});
		const { ctx } = createSignMock({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			transactionXdr: built.xdr,
			httpRequest: horizonPinMock({}),
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/time bound|maxTime/i);
			expect(message).not.toContain(source.secret());
			return true;
		});
	});

	it('refuses when Horizon network_passphrase does not match the wallet', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
		});
		const { ctx } = createSignMock({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			transactionXdr: built.xdr,
			httpRequest: horizonPinMock({ passphrase: sdk.Networks.PUBLIC }),
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/network_passphrase|network/i);
			expect(message).not.toContain(source.secret());
			return true;
		});
	});

	it('continueOnFail on policy reject returns sanitized error without secret', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const other = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
		});
		const { ctx } = createSignMock({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: other,
				allowedOperations: 'payment',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			transactionXdr: built.xdr,
			continueOnFail: true,
			httpRequest: horizonPinMock({}),
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(String(json.error ?? '')).toMatch(/Allowed Destinations/);
		expect(json).not.toHaveProperty('signedXdr');
		expect(JSON.stringify(json)).not.toContain(source.secret());
	});

	it('SEP-29 memo_required blocks returning a signature', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
		});

		const httpRequest = horizonPinMock({ accountId: dest, memoRequired: true });
		const { ctx } = createSignMock({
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
			transactionXdr: built.xdr,
			submit: false,
			httpRequest,
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/memo_required|SEP-29|requires a memo/i);
			expect(message).not.toContain(source.secret());
			return true;
		});
		expect(httpRequest).toHaveBeenCalled();
	});

	it('Sign+Submit settles through fake Horizon without leaking the secret', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildUnsignedPayment({
			sourceSecret: source.secret(),
			destination: dest,
			amount: '1',
		});

		const httpRequest = horizonPinMock({
			accountId: dest,
			onOther: async (method, url) => {
				if (method === 'POST' && url.endsWith('/transactions')) {
					return {
						statusCode: 200,
						body: { hash: built.hash, successful: true, ledger: 1 },
						headers: {},
					};
				}
				throw new Error(`unexpected http ${method} ${url}`);
			},
		});

		const { ctx } = createSignMock({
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
			transactionXdr: built.xdr,
			submit: true,
			httpRequest,
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json.submitted).toBe(true);
		expect(json.hash).toBe(built.hash);
		expect(JSON.stringify(json)).not.toContain(source.secret());
		expect(httpRequest).toHaveBeenCalled();
	});
});
