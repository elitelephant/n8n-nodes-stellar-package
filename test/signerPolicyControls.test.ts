/**
 * Regression suite for Signer policy High/Important controls (CI).
 * Fake Horizon only — no live network, no seeds in fixtures.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	checkPolicy,
	policyTransactionFromDecoded,
	MAX_SIGN_TIME_WINDOW_SECONDS,
} = require(join(root, 'dist/nodes/StellarSigner/checkPolicy.js')) as typeof import('../nodes/StellarSigner/checkPolicy');

const { parsePolicyFields } = require(join(
	root,
	'dist/nodes/StellarSigner/policyParse.js',
)) as typeof import('../nodes/StellarSigner/policyParse');

const { StellarSigner } = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const { Stellar } = require(join(
	root,
	'dist/nodes/Stellar/Stellar.node.js',
)) as typeof import('../nodes/Stellar/Stellar.node');

const { StellarTrigger } = require(join(
	root,
	'dist/nodes/StellarTrigger/StellarTrigger.node.js',
)) as typeof import('../nodes/StellarTrigger/StellarTrigger.node');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const NOW = Math.floor(Date.now() / 1000);
const FUTURE = NOW + 300;

function policyFor(dest: string, maxXlm = '10') {
	const parsed = parsePolicyFields({
		maxAmounts: `XLM=${maxXlm}`,
		allowedDestinations: dest,
		allowedOperations: '',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	});
	if (!parsed.ok) throw new Error('policy');
	return parsed.policy;
}

function buildPayment(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	memo?: ReturnType<typeof sdk.Memo.text>;
	maxTime?: number;
}): { xdr: string; hash: string } {
	const account = new sdk.Account(opts.source.publicKey(), '10');
	let builder = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime ?? FUTURE },
	}).addOperation(
		sdk.Operation.payment({
			destination: opts.destination,
			asset: sdk.Asset.native(),
			amount: opts.amount,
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

describe('Signer policy control regressions', () => {
	it('node surface: Stellar+Signer usableAsTool; Trigger is not', () => {
		expect(new Stellar().description.usableAsTool).toBe(true);
		expect(new StellarSigner().description.usableAsTool).toBe(true);
		expect(new StellarTrigger().description.usableAsTool).not.toBe(true);
	});

	it('empty Allowed Operations defaults to payment only (pathPayment refused)', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const policy = policyFor(dest);
		expect(policy.allowedOperations).toEqual(['payment']);

		const account = new sdk.Account(source.publicKey(), '1');
		const tx = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: PASSPHRASE,
			timebounds: { minTime: 0, maxTime: FUTURE },
		})
			.addOperation(
				sdk.Operation.pathPaymentStrictSend({
					sendAsset: sdk.Asset.native(),
					sendAmount: '1',
					destination: dest,
					destAsset: sdk.Asset.native(),
					destMin: '1',
					path: [],
				}),
			)
			.build();
		const policyTx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(tx.toXDR(), PASSPHRASE) as never,
		);
		const violation = checkPolicy(policy, policyTx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/Allowed Operations|doesn't include pathPayment/);
	});

	it('refuses fee-bump envelopes', () => {
		const source = sdk.Keypair.random();
		const feeSource = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const inner = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '1'), {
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
			.build();
		const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(
			feeSource,
			'200',
			inner,
			PASSPHRASE,
		);
		const policyTx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(bump.toXDR(), PASSPHRASE) as never,
		);
		expect(policyTx.isFeeBump).toBe(true);
		const violation = checkPolicy(policyFor(dest), policyTx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/Fee-bump/);
	});

	it('refuses empty-operation envelopes', () => {
		const dest = sdk.Keypair.random().publicKey();
		const violation = checkPolicy(
			policyFor(dest),
			{
				fee: '100',
				operations: [],
				timeBounds: { minTime: 0, maxTime: FUTURE },
			},
			{ nowSeconds: NOW },
		);
		expect(violation?.message).toMatch(/no operations/);
	});

	it('empty text memo does not satisfy SEP-29 (signature not returned)', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPayment({
			source,
			destination: dest,
			amount: '1',
			memo: sdk.Memo.text(''),
		});
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			memoRequired: true,
		});
		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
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
			expect(message).toMatch(/memo_required|SEP-29|requires a memo/i);
			expect(message).not.toContain(source.secret());
			return true;
		});
	});

	it('multi-item Sign accumulates Maximum Amounts across the run', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const a = buildPayment({ source, destination: dest, amount: '6' });
		const b = buildPayment({ source, destination: dest, amount: '6' });
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
		});
		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: a.xdr }, { xdr: b.xdr }],
			continueOnFail: true,
			httpRequest,
		});
		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const rows = out[0];
		expect(rows).toHaveLength(2);
		expect(rows[0].json).toMatchObject({ refused: false });
		expect(typeof (rows[0].json as { signedXdr?: string }).signedXdr).toBe('string');
		expect(String((rows[1].json as { error?: string }).error ?? '')).toMatch(
			/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/,
		);
		expect(rows[1].json).not.toHaveProperty('signedXdr');
		expect(JSON.stringify(rows)).not.toContain(source.secret());
	});

	it('continueOnFail on network pin failure never returns signedXdr', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPayment({ source, destination: dest, amount: '1' });
		const httpRequest = fakeHorizonHttp({
			passphrase: sdk.Networks.PUBLIC,
		});
		const ctx = createSignCtx({
			wallet: {
				secretKey: source.secret(),
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: PASSPHRASE,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			items: [{ xdr: built.xdr }],
			continueOnFail: true,
			httpRequest,
		});
		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect((json.details as any)?.refused).toBe(true);
		expect(json).not.toHaveProperty('signedXdr');
		expect(String(json.error ?? '')).toMatch(/network/i);
		expect(JSON.stringify(json)).not.toContain(source.secret());
	});

	it('maxTime window constant stays finite and matches checkPolicy', () => {
		expect(MAX_SIGN_TIME_WINDOW_SECONDS).toBe(3600);
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const built = buildPayment({
			source,
			destination: dest,
			amount: '1',
			maxTime: NOW + MAX_SIGN_TIME_WINDOW_SECONDS + 1,
		});
		const policyTx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(built.xdr, PASSPHRASE) as never,
		);
		const violation = checkPolicy(policyFor(dest), policyTx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/too far in the future/);
	});
});
