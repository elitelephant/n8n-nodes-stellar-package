import { describe, expect, it, vi } from 'vitest';
import { HorizonTransport } from '../transport/horizonTransport';
import { HorizonTransportError } from '../transport/types';
import { buildPayment } from '../transport/buildPayment';
import * as sdk from '@stellar/stellar-sdk/base';
import * as bundled from '../dist/bundled/stellar-base.js';
import {
	assertTimeLimitCoversBatch,
	buildUniquenessSaltSeconds,
	MIN_SECONDS_PER_BATCH_ITEM,
	SIGNER_MAX_WINDOW_SECONDS,
	uniquenessSaltMaxForTimeLimit,
} from '../transport/batchTiming';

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

	it('emits minTime at least one second before now (upper bound only; Build moves it back by a random spread)', async () => {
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
		expect(minTime).toBeLessThanOrEqual(after - 60 + 1);
		expect(minTime).toBeGreaterThan(0);
	});

	it('caps empty Fee at Wallet Maximum Fee default when p50 is high (N2B)', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '1' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return {
					last_ledger_base_fee: 100,
					fee_charged: { p50: '11961', p90: '50000' },
				};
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
			amount: '0.1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
		});
		expect(result.fee).toBe('1000');
	});

	it('refuses Fee below 100 and non-numeric Fee text (N7)', async () => {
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
		const base = {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
		};
		await expect(buildPayment(transport, { ...base, fee: '99' })).rejects.toMatchObject({
			kind: 'invalid_fee',
			message: expect.stringMatching(/at least 100/),
		});
		await expect(buildPayment(transport, { ...base, fee: '0' })).rejects.toMatchObject({
			kind: 'invalid_fee',
		});
		await expect(buildPayment(transport, { ...base, fee: 'abc' })).rejects.toMatchObject({
			kind: 'invalid_fee',
			message: expect.stringMatching(/whole number/),
		});
		await expect(buildPayment(transport, { ...base, fee: '-5' })).rejects.toMatchObject({
			kind: 'invalid_fee',
			message: expect.stringMatching(/whole number|Non-numeric/),
		});
		const ok = await buildPayment(transport, { ...base, fee: '100' });
		expect(ok.fee).toBe('100');
	});

	it('same-second equal Builds get distinct hashes when saltMax > 0 (F09 headroom)', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '50' });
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
		const params = {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
			timeLimitSeconds: 300,
			memo: 'same-memo',
			fee: '100',
		};
		// Separate caches so both read the same sequence (concurrent-run shape).
		// Retry a few times in case the 0..31 salt collides.
		let a = await buildPayment(transport, params, new Map());
		let b = await buildPayment(transport, params, new Map());
		for (let attempt = 0; attempt < 8 && a.hash === b.hash; attempt++) {
			a = await buildPayment(transport, params, new Map());
			b = await buildPayment(transport, params, new Map());
		}
		expect(a.sequence).toBe(b.sequence);
		expect(a.hash).not.toBe(b.hash);
		const decoded = sdk.TransactionBuilder.fromXDR(
			a.transactionXdr,
			PASSPHRASE,
		) as { timeBounds?: { maxTime?: string } };
		const maxTime = Number(decoded.timeBounds?.maxTime ?? 0);
		const now = Math.floor(Date.now() / 1000);
		expect(maxTime).toBeGreaterThanOrEqual(now + 300 - 2);
		expect(maxTime).toBeLessThanOrEqual(now + 300 + 31 + 2);
	});

	it('Time Limit 3600 => saltMax 0 => deterministic salt (F09)', async () => {
		expect(SIGNER_MAX_WINDOW_SECONDS).toBe(3600);
		expect(uniquenessSaltMaxForTimeLimit(3600)).toBe(0);
		expect(uniquenessSaltMaxForTimeLimit(3569)).toBe(31);
		expect(uniquenessSaltMaxForTimeLimit(3590)).toBe(10);
		for (let i = 0; i < 20; i++) {
			expect(buildUniquenessSaltSeconds(3600)).toBe(0);
		}

		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '51' });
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
		const params = {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
			timeLimitSeconds: 3600,
			memo: 'f09-det',
			fee: '100',
		};
		const a = await buildPayment(transport, params, new Map());
		const b = await buildPayment(transport, params, new Map());
		const maxA = Number(
			(
				sdk.TransactionBuilder.fromXDR(a.transactionXdr, PASSPHRASE) as {
					timeBounds?: { maxTime?: string };
				}
			).timeBounds?.maxTime ?? 0,
		);
		const maxB = Number(
			(
				sdk.TransactionBuilder.fromXDR(b.transactionXdr, PASSPHRASE) as {
					timeBounds?: { maxTime?: string };
				}
			).timeBounds?.maxTime ?? 0,
		);
		expect(Math.abs(maxA - maxB)).toBeLessThanOrEqual(1);
		const now = Math.floor(Date.now() / 1000);
		expect(maxA).toBeGreaterThanOrEqual(now + 3600 - 2);
		expect(maxA).toBeLessThanOrEqual(now + 3600 + 2);
	});

	it('empty Fee with maxFee 100 caps suggestFee (F29)', async () => {
		const httpRequest = fakeHorizon((path) => {
			if (path === `accounts/${SOURCE}`) {
				return accountBody({ id: SOURCE, sequence: '52' });
			}
			if (path === `accounts/${DEST}`) {
				return accountBody({ id: DEST });
			}
			if (path === 'fee_stats') {
				return { last_ledger_base_fee: 100, fee_charged: { p50: '5000' } };
			}
			throw new Error(`unexpected path ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const built = await buildPayment(transport, {
			sourceAccount: SOURCE,
			destination: DEST,
			amount: '1',
			assetCode: 'XLM',
			networkPassphrase: PASSPHRASE,
			fee: undefined,
			maxFee: 100,
		});
		expect(built.fee).toBe('100');
	});

	it('documents that salt is not payment idempotency (F08)', () => {
		expect(uniquenessSaltMaxForTimeLimit(3600)).toBe(0);
	});
});

describe('assertTimeLimitCoversBatch (finding 27)', () => {
	it('allows single-item and sufficient multi-item windows', () => {
		expect(() => assertTimeLimitCoversBatch(300, 1)).not.toThrow();
		expect(() => assertTimeLimitCoversBatch(64 * MIN_SECONDS_PER_BATCH_ITEM, 64)).not.toThrow();
	});

	it('hard-refuses default 300s for 64-item batches', () => {
		expect(() => assertTimeLimitCoversBatch(300, 64)).toThrow(/Time Limit.*64 items/i);
	});
});
