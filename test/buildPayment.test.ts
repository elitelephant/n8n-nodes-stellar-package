import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { HorizonTransport } = require(join(root, 'dist/transport/horizonTransport.js')) as typeof import('../transport/horizonTransport');
const { HorizonTransportError } = require(join(root, 'dist/transport/types.js')) as typeof import('../transport/types');
const { buildPayment } = require(join(root, 'dist/transport/buildPayment.js')) as typeof import('../transport/buildPayment');
const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');
const bundled = require(join(root, 'dist/bundled/stellar-base.js')) as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const SOURCE = sdk.Keypair.random().publicKey();
const DEST = sdk.Keypair.random().publicKey();
const ISSUER = sdk.Keypair.random().publicKey();

function accountBody(opts: {
	id: string;
	sequence?: string;
	balances?: Array<Record<string, unknown>>;
	memoRequired?: boolean;
}) {
	const data: Record<string, string> = {};
	if (opts.memoRequired) data['config.memo_required'] = 'MQ==';
	return {
		id: opts.id,
		account_id: opts.id,
		sequence: opts.sequence ?? '10',
		balances: opts.balances ?? [{ asset_type: 'native', balance: '100' }],
		data,
		data_attr: { ...data },
	};
}

function fakeHorizon(handler: (path: string) => unknown, passphrase = PASSPHRASE) {
	return vi.fn(async (opts: Record<string, unknown>) => {
		const url = String(opts.url ?? '');
		const path = url.replace(/^https?:\/\/[^/]+\/?/, '');
		// Build pins Horizon root network_passphrase (same helper as Sign/Submit).
		if (path === '' || path === '/') {
			return { network_passphrase: passphrase };
		}
		return handler(path);
	});
}

describe('buildPayment matrix (fake Horizon)', () => {
	it('builds unsigned native XLM payment with memo, fee, and agent fields', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '42' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});

		const result = await buildPayment(transport, {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1.5',
			assetCode: 'XLM',
			memo: 'INV-1001',
			timeLimitSeconds: 300,
			networkPassphrase: PASSPHRASE,
		});

		expect(result.source).toBe(SOURCE);
		expect(result.destination).toBe(DEST);
		expect(result.amount).toBe('1.5');
		expect(result.asset).toBe('XLM');
		expect(result.memo).toBe('INV-1001');
		expect(result.fee).toBe('100');
		expect(result.sequence).toBe('43');
		expect(result.hash).toMatch(/^[0-9a-f]{64}$/);
		expect(result.transactionXdr.length).toBeGreaterThan(50);

		const fromBundled = bundled.TransactionBuilder.fromXDR(
			result.transactionXdr,
			PASSPHRASE,
		) as { hash: () => Buffer; signatures: unknown[] };
		expect(Buffer.from(fromBundled.hash()).toString('hex')).toBe(result.hash);
		expect(Array.isArray(fromBundled.signatures) ? fromBundled.signatures.length : 0).toBe(0);

		const fromUnbundled = sdk.TransactionBuilder.fromXDR(
			result.transactionXdr,
			PASSPHRASE,
		) as { hash: () => Buffer };
		expect(Buffer.from(fromUnbundled.hash()).toString('hex')).toBe(result.hash);
	});

	it('builds issued-asset payment when destination has trustline', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '7' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({
					id: DEST,
					balances: [
						{ asset_type: 'native', balance: '10' },
						{
							asset_type: 'credit_alphanum4',
							asset_code: 'USDC',
							asset_issuer: ISSUER,
							balance: '5',
						},
					],
				});
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 200 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});

		const result = await buildPayment(transport, {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '2',
			assetCode: 'USDC',
			assetIssuer: ISSUER,
			networkPassphrase: PASSPHRASE,
		});

		expect(result.asset).toBe(`USDC:${ISSUER}`);
		expect(result.amount).toBe('2');
		expect(result.fee).toBe('200');
		expect(result.memo).toBeNull();
	});

	it('advances sequence across cached multi-item builds', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '100' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const cache = new Map();
		const first = await buildPayment(
			transport,
			{
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			},
			cache,
		);
		const second = await buildPayment(
			transport,
			{
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			},
			cache,
		);
		expect(first.sequence).toBe('101');
		expect(second.sequence).toBe('102');
		const sourceGets = httpRequest.mock.calls.filter((c) =>
			String(c[0]?.url ?? '').includes(`/accounts/${SOURCE}`),
		);
		expect(sourceGets).toHaveLength(1);
	});

	it('rejects missing source account (404)', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path.startsWith('accounts/')) {
				const err = Object.assign(new Error('Not Found'), {
					statusCode: 404,
					response: { status: 404, data: { title: 'Resource Missing' } },
				});
				throw err;
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({
			name: 'HorizonTransportError',
			kind: 'account_not_found',
			statusCode: 404,
		});
	});

	it('rejects missing destination account (404)', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE });
			}
			if (path.startsWith('accounts/')) {
				const err = Object.assign(new Error('Not Found'), {
					statusCode: 404,
					response: { status: 404, data: { title: 'Resource Missing' } },
				});
				throw err;
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({
			kind: 'destination_not_found',
			statusCode: 404,
		});
	});

	it('rejects bad amount', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: 'nope',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_amount' });
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '0',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_amount' });
	});

	it('rejects bad asset (missing issuer / issuer with XLM)', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'USDC',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_asset' });
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				assetIssuer: ISSUER,
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_asset' });
	});

	it('rejects bad destination (non-G / muxed out of scope)', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: 'not-an-address',
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_destination' });
	});

	it('rejects missing trustline for issued asset', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'USDC',
				assetIssuer: ISSUER,
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'no_trustline' });
	});

	it('rejects SEP-29 memo_required destination without memo', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST, memoRequired: true });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'memo_required' });
	});

	it('surfaces horizon down as network_error', async () => {
		const httpRequest = vi.fn(async () => {
			throw new Error('ECONNREFUSED');
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toBeInstanceOf(HorizonTransportError);
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'network_error' });
	});

	it('refuses when Horizon network_passphrase does not match Build credential', async () => {
		const httpRequest = fakeHorizon(() => {
			throw new Error('should not reach accounts after pin fail');
		}, sdk.Networks.PUBLIC);
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: SOURCE,
				destination: DEST,
				amount: '1',
				assetCode: 'XLM',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'network_mismatch' });
	});

	it('emits minTime strictly before now (Build slack)', async () => {
		const before = Math.floor(Date.now() / 1000);
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '1' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await buildPayment(transport, {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
			timeLimitSeconds: 300,
		});
		const after = Math.floor(Date.now() / 1000);
		const decoded = sdk.TransactionBuilder.fromXDR(
			result.transactionXdr,
			PASSPHRASE,
		) as { timeBounds?: { minTime?: string; maxTime?: string } };
		const minTime = Number(decoded.timeBounds?.minTime ?? 0);
		expect(minTime).toBeLessThan(before);
		expect(minTime).toBeGreaterThanOrEqual(before - 60 - 1);
		expect(minTime).toBeLessThanOrEqual(after - 60 + 1);
	});
});
