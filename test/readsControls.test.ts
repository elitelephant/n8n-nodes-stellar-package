import { describe, expect, it, vi } from 'vitest';
import {
	amountToStroops,
	HorizonTransport,
	hashReturnMemoMatches,
	hasCheckPaidSinceBound,
	isPagingTokenAfter,
	normalizeHashReturnMemoInput,
	normalizeHorizonUrl,
	parseReceivedAfterMs,
	paymentPassesCheckPaidSince,
	requireHorizonRecords,
	resolveAccountRef,
	isInboundToAccount,
	matchInvokeHostTransfer,
} from '../transport/horizonTransport';
import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import {
	coerceToStringParam,
	coerceTimeLimitSeconds,
	numberToPlainDecimal,
	requireStringParam,
} from '../transport/paramCoerce';
import {
	continueFailErrorJson,
	isContinueFailErrorShape,
} from '../nodes/helpers/continueFailError';
import { buildPayment } from '../transport/buildPayment';
import * as sdk from '@stellar/stellar-sdk/base';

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

	it('F10: number path must not silently round excess precision into acceptance', () => {
		const excess = '1.12345678';
		expect(() => amountToStroops(excess)).toThrow(/7 decimal/);
		const fromNumber = requireStringParam(1.12345678, 'Amount');
		expect(fromNumber).not.toBe('1.1234568');
		expect(() => amountToStroops(fromNumber)).toThrow(/7 decimal|Invalid amount/);
		expect(amountToStroops(requireStringParam(1.1234567, 'Amount'))).toBe(11_234_567n);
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
		for (const form of [seed, seed.toLowerCase(), ` ${seed} `]) {
			let thrown: unknown;
			try {
				resolveAccountRef(form);
			} catch (error) {
				thrown = error;
			}
			const text = JSON.stringify({
				message: (thrown as Error).message,
				kind: (thrown as { kind?: unknown }).kind,
			}).toLowerCase();
			for (let start = 0; start + 11 <= seed.length; start += 11) {
				expect(text).not.toContain(seed.slice(start, start + 11).toLowerCase());
			}
		}
		expect(() => resolveAccountRef('C' + 'A'.repeat(55))).toThrow(/G-address or M-address/);
		expect(resolveAccountRef(G_RECV).horizonAccountId).toBe(G_RECV);
	});

	it('normalizeHorizonUrl upgrades public http to https; keeps local http', () => {
		expect(normalizeHorizonUrl('http://horizon-testnet.stellar.org')).toBe(
			'https://horizon-testnet.stellar.org',
		);
		expect(normalizeHorizonUrl('http://localhost:8000')).toBe('http://localhost:8000');
		expect(normalizeHorizonUrl('http://127.0.0.1:8000/')).toBe('http://127.0.0.1:8000');
		expect(normalizeHorizonUrl('http://[::1]:8000')).toBe('http://[::1]:8000');
		expect(normalizeHorizonUrl('https://horizon-testnet.stellar.org/')).toBe(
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

	it('checkPaid account payments 404 → paid:false', async () => {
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
		const result = await transport.checkPaid({
			accountId: G_RECV,
			amount: '1',
			assetCode: 'XLM',
		});
		expect(result).toEqual({ paid: false });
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

describe('H-REUSE Check Paid since filters', () => {
	const OLD_HASH = 'aa'.repeat(32);
	const NEW_HASH = 'bb'.repeat(32);
	const OTHER_HASH = 'cc'.repeat(32);

	function paymentOp(overrides: Record<string, unknown> = {}) {
		return {
			type: 'payment',
			from: G_SEND,
			to: G_RECV,
			amount: '5.0000000',
			asset_type: 'native',
			transaction_successful: true,
			paging_token: '100',
			created_at: '2026-06-01T12:00:00Z',
			transaction_hash: OLD_HASH,
			transaction: { memo: 'ORD-1', memo_type: 'text' },
			...overrides,
		};
	}

	it('Since Cursor: a payment without a paging token cannot be proven newer and never matches', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: { records: [paymentOp({ id: 'op-9', paging_token: undefined })] },
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			memo: 'ORD-1',
			memoType: 'text',
			sinceCursor: '50',
		});
		expect(result.paid).toBe(false);
	});

	it('Received After: a payment created exactly at the bound does not pass', () => {
		const bound = Date.parse('2026-06-01T12:00:00Z');
		const base = { excludeHashes: new Set<string>(), excludeOperationIds: new Set<string>() };
		expect(
			paymentPassesCheckPaidSince(paymentOp({ created_at: '2026-06-01T12:00:00Z' }), {
				...base,
				afterCreatedAtMs: bound,
			}),
		).toBe(false);
		expect(
			paymentPassesCheckPaidSince(paymentOp({ created_at: '2026-06-01T12:00:01Z' }), {
				...base,
				afterCreatedAtMs: bound,
			}),
		).toBe(true);
	});

	it('parseReceivedAfterMs accepts ISO and unix seconds', () => {
		expect(parseReceivedAfterMs('2026-06-01T12:00:00Z')).toBe(
			Date.parse('2026-06-01T12:00:00Z'),
		);
		expect(parseReceivedAfterMs('1717243200')).toBe(1717243200 * 1000);
		expect(() => parseReceivedAfterMs('not-a-date')).toThrow(/ISO-8601|unix/);
	});

	it('isPagingTokenAfter compares numeric tokens', () => {
		expect(isPagingTokenAfter('200', '100')).toBe(true);
		expect(isPagingTokenAfter('100', '100')).toBe(false);
		expect(isPagingTokenAfter('99', '100')).toBe(false);
	});

	it('receivedAfter ignores older sticky payment', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					paymentOp({
						paging_token: '100',
						created_at: '2026-01-01T00:00:00Z',
						transaction_hash: OLD_HASH,
					}),
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const sticky = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
		});
		expect(sticky.paid).toBe(true);

		const filtered = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			receivedAfter: '2026-06-01T00:00:00Z',
		});
		expect(filtered.paid).toBe(false);
	});

	it('sinceCursor matches only newer paging tokens', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					paymentOp({
						paging_token: '300',
						created_at: '2026-07-01T00:00:00Z',
						transaction_hash: NEW_HASH,
					}),
					paymentOp({
						paging_token: '200',
						created_at: '2026-06-01T00:00:00Z',
						transaction_hash: OLD_HASH,
					}),
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const hit = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			sinceCursor: '200',
		});
		expect(hit.paid).toBe(true);
		expect(hit.match?.transaction_hash).toBe(NEW_HASH);

		const miss = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			sinceCursor: '300',
		});
		expect(miss.paid).toBe(false);
	});

	it('sinceTransactionHash excludes that tx and older created_at', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url ?? '');
			if (url.includes('/transactions/')) {
				const hash = url.split('/transactions/')[1]?.split(/[?#]/)[0] ?? '';
				if (hash === OLD_HASH) {
					return { hash: OLD_HASH, created_at: '2026-06-01T12:00:00Z' };
				}
				if (hash === NEW_HASH) {
					return { hash: NEW_HASH, created_at: '2026-07-01T00:00:00Z' };
				}
				throw new Error(`unexpected tx ${hash}`);
			}
			return {
				_embedded: {
					records: [
						paymentOp({
							paging_token: '300',
							created_at: '2026-07-01T00:00:00Z',
							transaction_hash: NEW_HASH,
						}),
						paymentOp({
							paging_token: '200',
							created_at: '2026-06-01T12:00:00Z',
							transaction_hash: OLD_HASH,
						}),
						paymentOp({
							paging_token: '100',
							created_at: '2026-05-01T00:00:00Z',
							transaction_hash: OTHER_HASH,
						}),
					],
				},
			};
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const hit = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			sinceTransactionHash: OLD_HASH,
		});
		expect(hit.paid).toBe(true);
		expect(hit.match?.transaction_hash).toBe(NEW_HASH);

		// Bound at the newest payment → that hash excluded and nothing strictly newer.
		const exhausted = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			sinceTransactionHash: NEW_HASH,
		});
		expect(exhausted.paid).toBe(false);
	});

	it('sinceTransactionHash 404 is a clear parameter error', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url ?? '');
			if (url.includes('/transactions/')) {
				const err = Object.assign(new Error('Request failed with status code 404'), {
					statusCode: 404,
					response: { status: 404, data: { detail: 'Not Found' } },
				});
				throw err;
			}
			return { _embedded: { records: [] } };
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.checkPaid({
				accountId: G_RECV,
				amount: '5',
				assetCode: 'XLM',
				sinceTransactionHash: OLD_HASH,
			}),
		).rejects.toMatchObject({ kind: 'invalid_parameter' });
	});

	it('excludeTransactionHashes blocks sticky reuse of the same match', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					paymentOp({
						paging_token: '100',
						created_at: '2026-06-01T12:00:00Z',
						transaction_hash: OLD_HASH,
					}),
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
		});
		expect(first.paid).toBe(true);
		const second = await transport.checkPaid({
			accountId: G_RECV,
			amount: '5',
			assetCode: 'XLM',
			excludeTransactionHashes: [String(first.match?.transaction_hash)],
		});
		expect(second.paid).toBe(false);
		expect(
			paymentPassesCheckPaidSince(paymentOp(), {
				excludeHashes: new Set([OLD_HASH]),
				excludeOperationIds: new Set(),
			}),
		).toBe(false);
	});

	it('N9: two equal payments in one tx are distinguished by operation id', async () => {
		const TX = 'a'.repeat(64);
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					paymentOp({
						id: 'op-2',
						paging_token: '200',
						created_at: '2026-06-01T12:00:01Z',
						transaction_hash: TX,
						amount: '3.0000000',
					}),
					paymentOp({
						id: 'op-1',
						paging_token: '100',
						created_at: '2026-06-01T12:00:00Z',
						transaction_hash: TX,
						amount: '3.0000000',
					}),
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.checkPaid({
			accountId: G_RECV,
			amount: '3',
			assetCode: 'XLM',
		});
		expect(first.paid).toBe(true);
		expect(first.match?.id).toBe('op-2');
		const second = await transport.checkPaid({
			accountId: G_RECV,
			amount: '3',
			assetCode: 'XLM',
			excludeOperationIds: [String(first.match?.id)],
		});
		expect(second.paid).toBe(true);
		expect(second.match?.id).toBe('op-1');
		const third = await transport.checkPaid({
			accountId: G_RECV,
			amount: '3',
			assetCode: 'XLM',
			excludeOperationIds: [String(first.match?.id), String(second.match?.id)],
		});
		expect(third.paid).toBe(false);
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

describe('Check Paid text memo trim + Match Any since bound', () => {
	it('hasCheckPaidSinceBound requires a non-empty since* field', () => {
		expect(hasCheckPaidSinceBound({})).toBe(false);
		expect(hasCheckPaidSinceBound({ receivedAfter: '  ' })).toBe(false);
		expect(hasCheckPaidSinceBound({ receivedAfter: '2026-06-01T00:00:00Z' })).toBe(true);
		expect(hasCheckPaidSinceBound({ sinceCursor: '100' })).toBe(true);
		expect(
			hasCheckPaidSinceBound({
				sinceTransactionHash: 'ab'.repeat(32),
			}),
		).toBe(true);
	});

	it('checkPaid text memo trims both ends when matching', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_SEND,
						to: G_RECV,
						amount: '2.0000000',
						asset_type: 'native',
						transaction_successful: true,
						transaction: { memo: '  order-1  ', memo_type: 'text' },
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
			amount: '2',
			assetCode: 'XLM',
			memo: 'order-1',
			memoType: 'text',
		});
		expect(hit.paid).toBe(true);
		const hitSpaced = await transport.checkPaid({
			accountId: G_RECV,
			amount: '2',
			assetCode: 'XLM',
			memo: ' order-1 ',
			memoType: 'text',
		});
		expect(hitSpaced.paid).toBe(true);
	});

	it('Build trims text memo ends on write', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url ?? '');
			if (url.endsWith('/') || /stellar\.org\/?$/.test(url)) {
				return { network_passphrase: PASSPHRASE };
			}
			if (url.includes(`/accounts/${G_SOURCE}`)) {
				return {
					id: G_SOURCE,
					account_id: G_SOURCE,
					sequence: '10',
					balances: [{ asset_type: 'native', balance: '100' }],
					data: {},
					data_attr: {},
				};
			}
			if (url.includes(`/accounts/${G_DEST}`)) {
				return {
					id: G_DEST,
					account_id: G_DEST,
					sequence: '1',
					balances: [{ asset_type: 'native', balance: '100' }],
					data: {},
					data_attr: {},
				};
			}
			if (url.includes('fee_stats')) {
				return { last_ledger_base_fee: 100 };
			}
			throw new Error(`unexpected ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await buildPayment(transport, {
			sourceAccount: G_SOURCE,
			destination: G_DEST,
			amount: '1',
			assetCode: 'XLM',
			memo: '  INV-42  ',
			timeLimitSeconds: 300,
			networkPassphrase: PASSPHRASE,
		});
		expect(result.memo).toBe('INV-42');
	});

	it('two Check Paid items in one run cannot both claim the same payment', async () => {
		const payment = {
			id: '5001',
			paging_token: '5001',
			type: 'payment',
			from: G_SEND,
			to: G_RECV,
			amount: '2.0000000',
			asset_type: 'native',
			transaction_successful: true,
			transaction_hash: 'ef'.repeat(32),
			created_at: new Date().toISOString(),
			transaction: { memo: 'ORDER-7', memo_type: 'text' },
		};
		const httpRequest = vi.fn(async (opts: { url?: string }) => {
			const url = String(opts.url ?? '');
			if (/stellar\.org\/?$/.test(url)) return { network_passphrase: PASSPHRASE };
			if (url.includes(`/accounts/${G_RECV}/payments`)) {
				return { _embedded: { records: [payment] } };
			}
			throw new Error(`unexpected ${url}`);
		});
		const node = new StellarV1();
		const ctx = {
			getInputData: () => [{ json: {} }, { json: {} }],
			getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
				const map: Record<string, unknown> = {
					operation: 'checkPaid',
					accountId: G_RECV,
					amount: '2',
					assetCode: 'XLM',
					assetIssuer: '',
					memo: 'ORDER-7',
					matchAnyMemo: false,
					memoType: 'text',
					receivedAfter: '',
					sinceTransactionHash: '',
					sinceCursor: '',
					searchLimit: 50,
					searchMaxPages: 5,
				};
				if (name in map) return map[name];
				if (fallback !== undefined) return fallback;
				throw new Error(`unexpected ${name}`);
			},
			getCredentials: vi.fn(async () => ({
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
			})),
			getNode: () => ({ name: 'Stellar' }),
			continueOnFail: () => false,
			helpers: { httpRequest },
		};
		const out = await node.execute.call(ctx as never);
		const paid = out[0].map((row) => (row.json as { paid?: boolean }).paid);
		expect(paid).toEqual([true, false]);
	});

	it('Match Any Memo without a since bound fails closed on the node', async () => {
		const httpRequest = vi.fn(async () => ({ network_passphrase: PASSPHRASE }));
		const node = new StellarV1();
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
				const map: Record<string, unknown> = {
					operation: 'checkPaid',
					accountId: G_RECV,
					amount: '1',
					assetCode: 'XLM',
					assetIssuer: '',
					memo: '',
					matchAnyMemo: true,
					memoType: 'text',
					receivedAfter: '',
					sinceTransactionHash: '',
					sinceCursor: '',
					searchLimit: 50,
					searchMaxPages: 5,
				};
				if (name in map) return map[name];
				if (fallback !== undefined) return fallback;
				throw new Error(`unexpected ${name}`);
			},
			getCredentials: vi.fn(async () => ({
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
			})),
			getNode: () => ({ name: 'Stellar' }),
			continueOnFail: () => false,
			helpers: { httpRequest },
		};
		await expect(node.execute.call(ctx as never)).rejects.toThrow(
			/Match Any Memo.*Received After|Since Transaction Hash|Since Cursor/,
		);
	});
});
