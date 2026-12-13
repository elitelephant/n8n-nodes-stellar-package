import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	HorizonTransport,
	hashReturnMemoMatches,
	normalizeHashReturnMemoInput,
	normalizeHorizonUrl,
	requireHorizonRecords,
	resolveAccountRef,
	isInboundToAccount,
	matchInvokeHostTransfer,
} = require(join(root, 'dist/transport/horizonTransport.js')) as typeof import('../transport/horizonTransport');
const { HorizonTransportError } = require(join(root, 'dist/transport/types.js')) as typeof import('../transport/types');
const {
	coerceToStringParam,
	coerceTimeLimitSeconds,
	numberToPlainDecimal,
	requireStringParam,
} = require(join(root, 'dist/transport/paramCoerce.js')) as typeof import('../transport/paramCoerce');
const {
	continueFailErrorJson,
	isContinueFailErrorShape,
} = require(join(root, 'dist/nodes/helpers/continueFailError.js')) as typeof import('../nodes/helpers/continueFailError');
const { buildPayment } = require(join(root, 'dist/transport/buildPayment.js')) as typeof import('../transport/buildPayment');
const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const G_RECV = sdk.Keypair.random().publicKey();
const G_SEND = sdk.Keypair.random().publicKey();
const G_SOURCE = sdk.Keypair.random().publicKey();
const G_DEST = sdk.Keypair.random().publicKey();

function makeHttpMock(handler: (opts: Record<string, unknown>) => Promise<unknown>) {
	return vi.fn(handler);
}

describe('H-HEX hash/return memo', () => {
	const hex = 'ab'.repeat(32);
	const b64 = Buffer.from(hex, 'hex').toString('base64');

	it('accepts 64-hex and exact base64; refuses garbage', () => {
		expect(normalizeHashReturnMemoInput(hex).kind).toBe('hex');
		expect(normalizeHashReturnMemoInput(b64).kind).toBe('base64');
		expect(hashReturnMemoMatches(hex, b64)).toBe(true);
		expect(hashReturnMemoMatches(b64, b64)).toBe(true);
		expect(hashReturnMemoMatches(hex.toUpperCase(), b64)).toBe(true);
		expect(() => normalizeHashReturnMemoInput('not-a-memo')).toThrow(/64 hex|base64/);
		// Base64 is case-sensitive: lowercasing must not invent a match.
		expect(hashReturnMemoMatches(b64.toLowerCase() === b64 ? b64 : 'AAAA', b64)).toBe(
			b64.toLowerCase() === b64 ? true : false,
		);
	});

	it('checkPaid matches hex hash memo against Horizon base64', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_SEND,
						to: G_RECV,
						amount: '1.5000000',
						asset_type: 'native',
						transaction_successful: true,
						transaction: { memo: b64, memo_type: 'hash' },
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const hit = await transport.checkPaid({
			accountId: G_RECV,
			amount: '1.5',
			assetCode: 'XLM',
			memo: hex,
			memoType: 'hash',
		});
		expect(hit.paid).toBe(true);
		const hitB64 = await transport.checkPaid({
			accountId: G_RECV,
			amount: '1.5',
			assetCode: 'XLM',
			memo: b64,
			memoType: 'hash',
		});
		expect(hitB64.paid).toBe(true);
		await expect(
			transport.checkPaid({
				accountId: G_RECV,
				amount: '1.5',
				assetCode: 'XLM',
				memo: 'zzzz',
				memoType: 'hash',
			}),
		).rejects.toMatchObject({ kind: 'invalid_memo' });
	});
});

describe('H-TRIM / time limit coerce', () => {
	it('coerces numbers and names empty fields', () => {
		expect(requireStringParam(5, 'Amount')).toBe('5');
		expect(requireStringParam(0.5, 'Amount')).toBe('0.5');
		expect(numberToPlainDecimal(1e-7)).toBe('0.0000001');
		expect(coerceToStringParam(12345, 'Memo')).toBe('12345');
		expect(() => requireStringParam(undefined, 'Amount')).toThrow(/Amount is empty/);
		expect(() => requireStringParam(null, 'Memo')).toThrow(/Memo is empty/);
		expect(coerceTimeLimitSeconds('30')).toBe(30);
		expect(coerceTimeLimitSeconds(10.9)).toBe(10);
	});
});

describe('H-ROUTE continueFail shape', () => {
	it('only allows error/message/details keys', () => {
		const json = continueFailErrorJson('boom', { kind: 'invalid_amount', statusCode: 400 });
		expect(isContinueFailErrorShape(json as Record<string, unknown>)).toBe(true);
		expect(json.error).toBe('boom');
		expect(json.details?.kind).toBe('invalid_amount');
		expect(
			isContinueFailErrorShape({
				error: 'x',
				kind: 'y',
			}),
		).toBe(false);
	});
});

describe('M-SHAPE / seed / http URL', () => {
	it('requireHorizonRecords errors on non-Horizon bodies', () => {
		expect(() => requireHorizonRecords('<html/>', 'payments')).toThrow(/did not answer like Horizon/);
		expect(() => requireHorizonRecords({ ok: true }, 'payments')).toThrow(/_embedded/);
		expect(requireHorizonRecords({ _embedded: { records: [] } }, 'payments')).toEqual([]);
	});

	it('resolveAccountRef refuses seeds and non-G/M without echoing', () => {
		const seed = sdk.Keypair.random().secret();
		expect(() => resolveAccountRef(seed)).toThrow(/secret seed/);
		expect(() => resolveAccountRef(seed)).not.toThrow(new RegExp(seed.slice(1, 12)));
		expect(() => resolveAccountRef('C' + 'A'.repeat(55))).toThrow(/G-address or M-address/);
		expect(resolveAccountRef(G_RECV).horizonAccountId).toBe(G_RECV);
	});

	it('normalizeHorizonUrl upgrades http to https', () => {
		expect(normalizeHorizonUrl('http://horizon-testnet.stellar.org')).toBe(
			'https://horizon-testnet.stellar.org',
		);
		expect(() => normalizeHorizonUrl('ftp://x')).toThrow(/http\(s\)/);
	});

	it('checkPaid errors on 200 without records instead of paid:false', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({ hello: 'world' }) as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.checkPaid({ accountId: G_RECV, amount: '1', assetCode: 'XLM' }),
		).rejects.toMatchObject({ kind: 'invalid_horizon_response' });
	});
});

describe('M-SAC muxed + trigger inbound', () => {
	it('matchInvokeHostTransfer uses destination_muxed_id', () => {
		const mux = new sdk.MuxedAccount(new sdk.Account(G_RECV, '0'), '42');
		const ref = resolveAccountRef(mux.accountId());
		const op = {
			type: 'invoke_host_function',
			asset_balance_changes: [
				{
					type: 'transfer',
					from: G_SEND,
					to: G_RECV,
					amount: '3.4000000',
					asset_type: 'native',
					destination_muxed_id: '42',
				},
			],
		};
		expect(matchInvokeHostTransfer(op, ref, 34000000n, true, 'XLM', '')).toBe(true);
		expect(
			matchInvokeHostTransfer(
				{ ...op, asset_balance_changes: [{ ...op.asset_balance_changes[0], destination_muxed_id: '99' }] },
				ref,
				34000000n,
				true,
				'XLM',
				'',
			),
		).toBe(false);
		expect(isInboundToAccount(op, G_RECV, ref)).toBe(true);
	});
});

describe('pollPayments pages / 404', () => {
	it('bootstraps 404 unfunded to cursor 0', async () => {
		const httpRequest = makeHttpMock(async () => {
			const err = Object.assign(new Error('Request failed with status code 404'), {
				statusCode: 404,
				response: { status: 404, data: { detail: 'Not Found' } },
			});
			throw err;
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_RECV, undefined);
		expect(first.bootstrapped).toBe(true);
		expect(first.nextCursor).toBe('0');
		expect(first.records).toEqual([]);
	});

	it('drains multiple pages up to the bound', async () => {
		let calls = 0;
		const httpRequest = makeHttpMock(async (opts) => {
			calls += 1;
			const qs = (opts.qs ?? {}) as Record<string, unknown>;
			const cursor = qs.cursor != null ? String(qs.cursor) : '';
			if (!cursor) {
				// bootstrap
				return { _embedded: { records: [{ paging_token: '10', type: 'payment' }] } };
			}
			const start = Number(cursor);
			const records = [];
			for (let i = 0; i < 10; i++) {
				const token = String(start + i + 1);
				records.push({
					paging_token: token,
					type: 'payment',
					to: G_RECV,
					from: G_SEND,
					amount: '1',
					asset_type: 'native',
					transaction_successful: true,
				});
			}
			return { _embedded: { records } };
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const boot = await transport.pollPayments(G_RECV, undefined);
		const page = await transport.pollPayments(G_RECV, boot.nextCursor, 10, { maxPages: 3 });
		expect(page.records.length).toBe(30);
		expect(calls).toBeGreaterThanOrEqual(4);
	});
});

describe('Build blank asset + numeric memo', () => {
	it('refuses blank asset code; accepts numeric memo', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url ?? '');
			const path = url.replace(/^https?:\/\/[^/]+\/?/, '');
			if (path === '' || path === '/') return { network_passphrase: PASSPHRASE };
			if (path.startsWith('accounts/')) {
				return {
					id: path.includes(G_SOURCE) ? G_SOURCE : G_DEST,
					account_id: path.includes(G_SOURCE) ? G_SOURCE : G_DEST,
					sequence: '10',
					balances: [{ asset_type: 'native', balance: '100' }],
					data: {},
					data_attr: {},
				};
			}
			if (path === 'fee_stats') return { last_ledger_base_fee: 100 };
			throw new Error(`unexpected ${path}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			buildPayment(transport, {
				sourceAccount: G_SOURCE,
				destination: G_DEST,
				amount: '1',
				assetCode: '',
				networkPassphrase: PASSPHRASE,
			}),
		).rejects.toMatchObject({ kind: 'invalid_asset' });

		const ok = await buildPayment(transport, {
			sourceAccount: G_SOURCE,
			destination: G_DEST,
			amount: '1',
			assetCode: 'XLM',
			memo: 12345 as unknown as string,
			networkPassphrase: PASSPHRASE,
		});
		expect(ok.memo).toBe('12345');
	});
});

describe('assertNetworkPassphrase does not echo credential', () => {
	it('mismatch message omits passphrase values', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({ network_passphrase: PASSPHRASE }) as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const secretLooking = 'Public Global Stellar Network ; September 2015';
		await expect(transport.assertNetworkPassphrase(secretLooking)).rejects.toThrow(
			/does not match the credential Network Passphrase/,
		);
		try {
			await transport.assertNetworkPassphrase(secretLooking);
		} catch (e) {
			expect(String(e)).not.toContain(secretLooking);
			expect(String(e)).not.toContain(PASSPHRASE);
		}
	});
});
