import { describe, expect, it, vi } from 'vitest';
import {
	HorizonTransport,
	amountToStroops,
	assertTxHash,
	enrichPaymentRecord,
	extractMemoCheckFromXdr,
	hashFromXdr,
	hashesFromXdr,
	isInboundToAccount,
	lookupResponseMatchesIdentity,
	normalizeAmount,
	opIsNativeAsset,
	resolveAccountRef,
} from '../transport/horizonTransport';
import { HorizonTransportError, MemoRequiredError, UNCERTAIN_SUBMIT_KINDS } from '../transport/types';
import * as sdk from '@stellar/stellar-sdk/base';

const G_TEST = sdk.Keypair.random().publicKey();
const G_OTHER = sdk.Keypair.random().publicKey();
const G_SEND = sdk.Keypair.random().publicKey();
const G_ISSUER1 = sdk.Keypair.random().publicKey();
const G_ISSUER2 = sdk.Keypair.random().publicKey();
const G_EVIL = sdk.Keypair.random().publicKey();
const G_FUNDER = sdk.Keypair.random().publicKey();
const G_OLD = sdk.Keypair.random().publicKey();

function makeHttpMock(handler: (opts: Record<string, unknown>) => Promise<unknown>) {
	return vi.fn(handler);
}

function buildPaymentXdr(opts: { withMemo: boolean; destination?: string }) {
	const kp = sdk.Keypair.random();
	const destination = opts.destination ?? sdk.Keypair.random().publicKey();
	const account = new sdk.Account(kp.publicKey(), '1');
	let builder = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: sdk.Networks.TESTNET,
		timebounds: { minTime: 1, maxTime: 2000000000 },
	}).addOperation(
		sdk.Operation.payment({
			destination,
			asset: sdk.Asset.native(),
			amount: '1',
		}),
	);
	if (opts.withMemo) {
		builder = builder.addMemo(sdk.Memo.text('INV-1')) as typeof builder;
	}
	const tx = builder.build();
	tx.sign(kp);
	return {
		xdr: tx.toXDR(),
		hash: Buffer.from(tx.hash()).toString('hex'),
		destination,
		passphrase: sdk.Networks.TESTNET,
	};
}

describe('amountToStroops / normalizeAmount', () => {
	it('equates trailing zeros via stroops', () => {
		expect(amountToStroops('10000')).toBe(amountToStroops('10000.0000000'));
		expect(normalizeAmount('10000')).toBe('10000.0000000');
		expect(normalizeAmount('1.5')).toBe('1.5000000');
	});

	it('rejects garbage, negatives, and too many decimals', () => {
		expect(() => amountToStroops('nope')).toThrow(/Invalid amount/);
		expect(() => amountToStroops('-1')).toThrow(/Invalid amount/);
		expect(() => amountToStroops('1.12345678')).toThrow(/7 decimal/);
	});
});

describe('isInboundToAccount / opIsNativeAsset', () => {
	it('accepts payment to account and rejects outbound', () => {
		expect(
			isInboundToAccount(
				{ type: 'payment', to: 'GRECV', from: G_SEND },
				'GRECV',
			),
		).toBe(true);
		expect(
			isInboundToAccount(
				{ type: 'payment', to: G_OTHER, from: 'GRECV' },
				'GRECV',
			),
		).toBe(false);
	});

	it('matches muxed receiver only when to is the same G account', () => {
		const ref = {
			horizonAccountId: 'GRECV',
			muxedAddress: 'MRECV',
			muxedId: '42',
		};
		expect(
			isInboundToAccount(
				{ type: 'payment', to: 'GRECV', to_muxed: 'MRECV', to_muxed_id: '42', from: G_SEND },
				'GRECV',
				ref,
			),
		).toBe(true);
		expect(
			isInboundToAccount(
				{ type: 'payment', to: G_OTHER, to_muxed_id: '42', from: 'GRECV' },
				'GRECV',
				ref,
			),
		).toBe(false);
		expect(
			isInboundToAccount(
				{ type: 'create_account', account: 'GRECV', funder: 'GFUND' },
				'GRECV',
				ref,
			),
		).toBe(false);
	});

	it('uses create_account.account and account_merge.into', () => {
		expect(
			isInboundToAccount(
				{ type: 'create_account', account: 'GNEW', funder: 'GFUND' },
				'GNEW',
			),
		).toBe(true);
		expect(
			isInboundToAccount(
				{ type: 'account_merge', into: 'GINTO', account: G_OLD },
				'GINTO',
			),
		).toBe(true);
	});

	it('treats create_account as native without asset_type; rejects credit XLM spoof', () => {
		expect(opIsNativeAsset({ type: 'create_account', account: 'G' })).toBe(true);
		expect(
			opIsNativeAsset({
				type: 'payment',
				asset_type: 'credit_alphanum4',
				asset_code: 'XLM',
			}),
		).toBe(false);
		expect(opIsNativeAsset({ type: 'payment', asset_type: 'native' })).toBe(true);
	});
});

describe('classifySubmitResponse', () => {
	const transport = new HorizonTransport({
		httpRequest: async () => ({}),
		horizonUrl: 'https://horizon-testnet.stellar.org',
	});

	it('maps 415 to unsupported_media_type (final)', () => {
		const o = transport.classifySubmitResponse(415, {
			type: 'https://stellar.org/horizon-errors/unsupported_media_type',
			title: 'Unsupported Media Type',
		});
		expect(o.kind).toBe('unsupported_media_type');
		expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(false);
	});

	it('maps TRY_AGAIN_LATER to try_again_later (uncertain)', () => {
		const o = transport.classifySubmitResponse(503, { status: 'TRY_AGAIN_LATER' });
		expect(o.kind).toBe('try_again_later');
		expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(true);
	});

	it('maps bare 503 to stale_history (uncertain lookup)', () => {
		const o = transport.classifySubmitResponse(503, { title: 'Service Unavailable' });
		expect(o.kind).toBe('stale_history');
		expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(true);
	});

	it('maps HTTP 200 with successful:false to the uncertain kind (the lookup decides)', () => {
		const o = transport.classifySubmitResponse(200, { successful: false });
		expect(o.kind).toBe('unknown');
		expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(true);
	});

	it('maps HTTP 200 without successful:true and a hash to the uncertain kind, never success', () => {
		const missing = transport.classifySubmitResponse(200, { hash: 'aa' });
		expect(missing.kind).toBe('unknown');
		const truthyString = transport.classifySubmitResponse(200, { successful: 'true' });
		expect(truthyString.kind).toBe('unknown');
		const noHash = transport.classifySubmitResponse(200, { successful: true });
		expect(noHash.kind).toBe('unknown');
		const ok = transport.classifySubmitResponse(200, { successful: true, hash: 'aa' });
		expect(ok.kind).toBe('success');
	});

	it('maps tx_bad_seq to uncertain lookup kind', () => {
		const o = transport.classifySubmitResponse(400, {
			title: 'Transaction Failed',
			extras: { result_codes: { transaction: 'tx_bad_seq' } },
		});
		expect(o.kind).toBe('tx_bad_seq');
		expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(true);
	});

	it('serializes extras objects in the message', () => {
		const o = transport.classifySubmitResponse(400, {
			title: 'Transaction Failed',
			extras: { result_codes: { transaction: 'tx_failed' } },
		});
		expect(o.message).not.toContain('[object Object]');
		expect(o.message).toContain('result_codes');
	});
});

describe('submit form encoding', () => {
	it('POSTs application/x-www-form-urlencoded with tx=', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			expect(opts.method).toBe('POST');
			expect(opts.json).toBe(false);
			expect(String((opts.headers as Record<string, string>)['Content-Type'])).toContain(
				'application/x-www-form-urlencoded',
			);
			expect(typeof opts.body).toBe('string');
			expect(String(opts.body).startsWith('tx=')).toBe(true);
			return {
				statusCode: 400,
				body: {
					type: 'https://stellar.org/horizon-errors/transaction_malformed',
					title: 'Transaction Malformed',
				},
				headers: {},
			};
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const outcome = await transport.submitTransactionXdr('AAAA');
		expect(outcome.kind).toBe('transaction_malformed');
		expect(httpRequest).toHaveBeenCalledOnce();
	});
});

describe('checkPaid inbound and issuer', () => {
	it('matches Horizon-shaped create_account (no asset_type) with trailing-zero amount', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'create_account',
						account: G_TEST,
						funder: G_FUNDER,
						starting_balance: '10000.0000000',
						transaction_successful: true,
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '10000',
			assetCode: 'XLM',
		});
		expect(result.paid).toBe(true);
	});

	it('rejects outbound payment with the same amount', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_TEST,
						to: G_OTHER,
						amount: '10.0000000',
						transaction_successful: true,
						asset_type: 'native',
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '10',
			assetCode: 'XLM',
		});
		expect(result.paid).toBe(false);
	});

	it('rejects credit asset_code XLM when native is wanted', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_SEND,
						to: G_TEST,
						amount: '1.0000000',
						asset_type: 'credit_alphanum4',
						asset_code: 'XLM',
						asset_issuer: G_EVIL,
						transaction_successful: true,
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'XLM',
		});
		expect(result.paid).toBe(false);
	});

	it('skips account_merge (Horizon has no amount)', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'account_merge',
						account: G_OLD,
						into: G_TEST,
						transaction_successful: true,
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'XLM',
		});
		expect(result.paid).toBe(false);
	});

	it('throws when non-native asset lacks issuer', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.checkPaid({
				accountId: G_TEST,
				amount: '1',
				assetCode: 'USDC',
			}),
		).rejects.toMatchObject({ kind: 'invalid_asset' });
	});

	it('matches credit asset case-sensitively for the given issuer', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_SEND,
						to: G_TEST,
						amount: '1.0000000',
						asset_type: 'credit_alphanum4',
						asset_code: 'USDC',
						asset_issuer: G_ISSUER1,
						transaction_successful: true,
						transaction: {},
					},
					{
						type: 'payment',
						from: G_SEND,
						to: G_TEST,
						amount: '1.0000000',
						asset_type: 'credit_alphanum4',
						asset_code: 'USDC',
						asset_issuer: G_ISSUER2,
						transaction_successful: true,
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const missCase = await transport.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'usdc',
			assetIssuer: G_ISSUER2,
		});
		expect(missCase.paid).toBe(false);
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'USDC',
			assetIssuer: G_ISSUER2,
		});
		expect(result.paid).toBe(true);
		expect(result.match?.asset_issuer).toBe(G_ISSUER2);
	});

	it('rejects zero amount; requires memoType; rejects memo id when text wanted', async () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.checkPaid({ accountId: G_TEST, amount: '0', assetCode: 'XLM' }),
		).rejects.toMatchObject({ kind: 'invalid_amount' });
		await expect(
			transport.checkPaid({
				accountId: G_TEST,
				amount: '1',
				assetCode: 'XLM',
				memo: '123',
			}),
		).rejects.toMatchObject({ kind: 'invalid_memo' });

		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'payment',
						from: G_SEND,
						to: G_TEST,
						amount: '1.0000000',
						asset_type: 'native',
						transaction_successful: true,
						transaction: { memo: '123', memo_type: 'id' },
					},
				],
			},
		}));
		const t2 = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const miss = await t2.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'XLM',
			memo: '123',
			memoType: 'text',
		});
		expect(miss.paid).toBe(false);
		const hit = await t2.checkPaid({
			accountId: G_TEST,
			amount: '1',
			assetCode: 'XLM',
			memo: '123',
			memoType: 'id',
		});
		expect(hit.paid).toBe(true);
	});

	it('matches invoke_host_function SAC transfers and nets same-op clawback', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'invoke_host_function',
						transaction_successful: true,
						asset_balance_changes: [
							{
								type: 'transfer',
								from: G_SEND,
								to: G_TEST,
								amount: '0.2000000',
								asset_type: 'credit_alphanum4',
								asset_code: 'USDC',
								asset_issuer: 'GISSUER',
							},
						],
						transaction: {},
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.checkPaid({
			accountId: G_TEST,
			amount: '0.2',
			assetCode: 'USDC',
			assetIssuer: 'GISSUER',
		});
		expect(result.paid).toBe(true);

		const clawed = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						type: 'invoke_host_function',
						transaction_successful: true,
						asset_balance_changes: [
							{
								type: 'transfer',
								from: G_SEND,
								to: G_TEST,
								amount: '10.0000000',
								asset_type: 'credit_alphanum4',
								asset_code: 'USDC',
								asset_issuer: 'GISSUER',
							},
							{
								type: 'clawback',
								from: G_TEST,
								amount: '10.0000000',
								asset_type: 'credit_alphanum4',
								asset_code: 'USDC',
								asset_issuer: 'GISSUER',
							},
						],
						transaction: {},
					},
				],
			},
		}));
		const t2 = new HorizonTransport({
			httpRequest: clawed as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const net = await t2.checkPaid({
			accountId: G_TEST,
			amount: '10',
			assetCode: 'USDC',
			assetIssuer: 'GISSUER',
		});
		expect(net.paid).toBe(false);
	});
});

describe('pollPayments bootstrap', () => {
	it('emits no records on first poll and stores cursor for a stale tip', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'cursor-9',
						type: 'payment',
						created_at: '2020-01-01T00:00:00Z',
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined);
		expect(first.bootstrapped).toBe(true);
		expect(first.records).toEqual([]);
		expect(first.nextCursor).toBe('cursor-9');
	});

	it('emits catch-up inbound on bootstrap and parks cursor at tip (not pre-publish)', async () => {
		const recent = new Date().toISOString();
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'tip',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '2',
						created_at: recent,
					},
					{
						paging_token: 'gap-older',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '1',
						created_at: new Date(Date.now() - 30_000).toISOString(),
					},
					{
						paging_token: 'ancient',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '9',
						created_at: '2020-01-01T00:00:00Z',
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined, 200, {
			bootstrapCatchupMs: 60_000,
		});
		expect(first.bootstrapped).toBe(true);
		expect(first.incompleteBootstrap).toBeUndefined();
		// Both gap payments emit; ancient pre-publish does not.
		expect(first.records.map((r) => r.paging_token)).toEqual(['gap-older', 'tip']);
		expect(first.nextCursor).toBe('tip');
	});

	it('N6 created_at boundary: ops at/after cutoff emit; strictly older do not', async () => {
		const catchupMs = 60_000;
		const now = Date.now();
		const atCutoff = new Date(now - catchupMs + 500).toISOString();
		const justOlder = new Date(now - catchupMs - 1_000).toISOString();
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'tip',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '1',
						created_at: new Date(now).toISOString(),
					},
					{
						paging_token: 'at-cutoff',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '2',
						created_at: atCutoff,
					},
					{
						paging_token: 'older',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '3',
						created_at: justOlder,
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined, 200, {
			bootstrapCatchupMs: catchupMs,
		});
		expect(first.records.map((r) => r.paging_token)).toEqual(['at-cutoff', 'tip']);
		expect(first.records.map((r) => r.paging_token)).not.toContain('older');
	});

	it('F21: page-cap before catch-up cutoff sets incompleteBootstrap', async () => {
		const recent = new Date().toISOString();
		const tipPage = [
			{
				paging_token: 'p0-0',
				type: 'payment',
				to: G_TEST,
				from: G_SEND,
				amount: '1',
				created_at: recent,
			},
			{
				paging_token: 'p0-1',
				type: 'payment',
				to: G_TEST,
				from: G_SEND,
				amount: '1',
				created_at: recent,
			},
		];
		const httpRequest = makeHttpMock(async () => ({
			_embedded: { records: tipPage },
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined, 2, {
			bootstrapCatchupMs: 60 * 60 * 1000,
			maxPages: 1,
			pageSize: 2,
		});
		expect(first.bootstrapped).toBe(true);
		expect(first.incompleteBootstrap).toBe(true);
		expect(first.records.map((r) => r.paging_token)).toEqual(['p0-1', 'p0-0']);
		expect(first.nextCursor).toBe('p0-0');
	});

	it('bootstrap skips outbound in catch-up and still parks at newest raw tip', async () => {
		const recent = new Date().toISOString();
		const page = [
			{
				paging_token: 'out-tip',
				type: 'payment',
				from: G_TEST,
				to: G_SEND,
				created_at: recent,
			},
			{
				paging_token: 'in-tip',
				type: 'payment',
				to: G_TEST,
				from: G_SEND,
				amount: '1',
				created_at: recent,
			},
			{
				paging_token: 'older-out',
				type: 'payment',
				from: G_TEST,
				to: G_SEND,
				created_at: '2020-01-01T00:00:00Z',
			},
		];
		// Horizon cursor is exclusive: asc from tip returns nothing when already parked there.
		const httpRequest = makeHttpMock(async (opts) => {
			const cursor = opts.qs && typeof opts.qs === 'object' ? opts.qs.cursor : undefined;
			if (cursor != null && String(cursor) !== '') {
				return { _embedded: { records: [] } };
			}
			return { _embedded: { records: page } };
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined, 200, {
			bootstrapCatchupMs: 60_000,
		});
		expect(first.bootstrapped).toBe(true);
		expect(first.records.map((r) => r.paging_token)).toEqual(['in-tip']);
		expect(first.nextCursor).toBe('out-tip');

		const second = await transport.pollPayments(G_TEST, first.nextCursor, 200, {
			maxPages: 1,
		});
		// Cursor already at tip — no re-emit.
		expect(second.records).toEqual([]);
	});

	it('emits inbound SAC invoke_host_function and advances cursor', async () => {
		const sacOp = {
			paging_token: 'sac-1',
			type: 'invoke_host_function',
			transaction_successful: true,
			created_at: new Date().toISOString(),
			asset_balance_changes: [
				{
					type: 'transfer',
					from: G_SEND,
					to: G_TEST,
					amount: '4.2000000',
					asset_type: 'native',
				},
			],
		};
		const httpRequest = makeHttpMock(async (opts) => {
			const qs = (opts.qs ?? {}) as Record<string, unknown>;
			if (qs.cursor != null) {
				return { _embedded: { records: [sacOp] } };
			}
			return {
				_embedded: {
					records: [
						{ ...sacOp, created_at: '2020-01-01T00:00:00Z' },
					],
				},
			};
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const boot = await transport.pollPayments(G_TEST, undefined, 200, {
			bootstrapCatchupMs: 1,
		});
		expect(boot.records).toEqual([]);
		expect(boot.nextCursor).toBe('sac-1');

		const page = await transport.pollPayments(G_TEST, '0', 200, { maxPages: 1 });
		expect(page.records).toHaveLength(1);
		expect(page.records[0]?.type).toBe('invoke_host_function');
		expect(page.records[0]?.amount).toBe('4.2000000');
		expect(page.records[0]?.from).toBe(G_SEND);
		expect(page.records[0]?.to).toBe(G_TEST);
		expect(page.nextCursor).toBe('sac-1');
	});

	it('enrichPaymentRecord normalizes account_merge with explicit null amount', () => {
		const enriched = enrichPaymentRecord({
			type: 'account_merge',
			account: G_OLD,
			into: G_TEST,
			paging_token: 'm1',
		});
		expect(enriched.from).toBe(G_OLD);
		expect(enriched.to).toBe(G_TEST);
		expect(enriched.amount).toBeNull();
		expect(enriched.asset_type).toBe('native');
	});

	it('bootstraps empty accounts with cursor 0 so later polls emit first payments', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: { records: [] },
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined);
		expect(first.bootstrapped).toBe(true);
		expect(first.records).toEqual([]);
		expect(first.nextCursor).toBe('0');
	});

	it('bootstraps unfunded accounts (404) to cursor 0', async () => {
		const httpRequest = makeHttpMock(async () => {
			const err = new Error('Request failed with status code 404') as Error & {
				statusCode: number;
			};
			err.statusCode = 404;
			throw err;
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const first = await transport.pollPayments(G_TEST, undefined);
		expect(first.bootstrapped).toBe(true);
		expect(first.records).toEqual([]);
		expect(first.nextCursor).toBe('0');
	});

	it('sampleOnly returns one recent inbound without a nextCursor', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						paging_token: '2',
						type: 'payment',
						to: G_TEST,
						from: G_SEND,
						amount: '1',
						memo: 'order-1',
						memo_type: 'text',
					},
					{
						paging_token: '1',
						type: 'payment',
						to: 'GOTHER',
						from: G_TEST,
						amount: '9',
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const sample = await transport.pollPayments(G_TEST, undefined, 200, {
			sampleOnly: true,
		});
		expect(sample.bootstrapped).toBe(true);
		expect(sample.nextCursor).toBeUndefined();
		expect(sample.records).toHaveLength(1);
		expect(sample.records[0]?.paging_token).toBe('2');
		expect(sample.records[0]?.memo).toBe('order-1');
	});

	it('drains multiple pages until catch-up bound', async () => {
		const pages: Record<string, unknown>[] = [
			{
				_embedded: {
					records: [
						{ paging_token: 'a', type: 'payment', to: G_TEST, amount: '1' },
						{ paging_token: 'b', type: 'payment', to: G_TEST, amount: '2' },
					],
				},
			},
			{
				_embedded: {
					records: [{ paging_token: 'c', type: 'payment', to: G_TEST, amount: '3' }],
				},
			},
		];
		let call = 0;
		const httpRequest = makeHttpMock(async () => {
			const page = pages[call] ?? { _embedded: { records: [] } };
			call += 1;
			return page;
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const polled = await transport.pollPayments(G_TEST, '0', 2, { maxPages: 5 });
		expect(polled.records.map((r) => r.paging_token)).toEqual(['a', 'b', 'c']);
		expect(polled.nextCursor).toBe('c');
		expect(call).toBe(2);
	});

	it('rejects non-Horizon JSON on poll instead of storing cursor 0', async () => {
		const httpRequest = makeHttpMock(async () => ({ html: true }));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(transport.pollPayments(G_TEST, undefined)).rejects.toThrow(/Horizon/);
	});
});

describe('account ref / hash helpers', () => {
	it('decodes muxed M address to G + id', () => {
		const kp = sdk.Keypair.random();
		const mux = new sdk.MuxedAccount(new sdk.Account(kp.publicKey(), '0'), '42');
		const ref = resolveAccountRef(mux.accountId());
		expect(ref.horizonAccountId).toBe(kp.publicKey());
		expect(ref.muxedId).toBe('42');
		expect(ref.muxedAddress).toBe(mux.accountId());
	});

	it('assertTxHash normalizes and rejects garbage', () => {
		const hex = 'ab'.repeat(32);
		expect(assertTxHash(`0x${hex.toUpperCase()}`)).toBe(hex);
		expect(() => assertTxHash('short')).toThrow(/Invalid transaction hash/);
	});

	it('fee-bump lookup hash is the inner hash', () => {
		const kp = sdk.Keypair.random();
		const feeKp = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const account = new sdk.Account(kp.publicKey(), '1');
		const inner = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: sdk.Networks.TESTNET,
			timebounds: { minTime: 1, maxTime: 2000000000 },
		})
			.addOperation(
				sdk.Operation.payment({
					destination: dest,
					asset: sdk.Asset.native(),
					amount: '1',
				}),
			)
			.build();
		inner.sign(kp);
		const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(
			feeKp,
			'300',
			inner,
			sdk.Networks.TESTNET,
		);
		bump.sign(feeKp);
		const { envelopeHash, lookupHash } = hashesFromXdr(bump.toXDR(), sdk.Networks.TESTNET);
		expect(lookupHash).toBe(Buffer.from(inner.hash()).toString('hex'));
		expect(envelopeHash).toBe(Buffer.from(bump.hash()).toString('hex'));
		expect(envelopeHash).not.toBe(lookupHash);
		expect(hashFromXdr(bump.toXDR(), sdk.Networks.TESTNET)).toBe(envelopeHash);
	});
});

describe('SEP-29 from XDR', () => {
	it('extracts destination and memo from a payment XDR', () => {
		const { xdr, destination, passphrase } = buildPaymentXdr({ withMemo: true });
		const check = extractMemoCheckFromXdr(xdr, passphrase);
		expect(check.hasMemo).toBe(true);
		expect(check.destinations).toContain(destination);
	});

	it('omits createAccount destinations from SEP-29 (account cannot exist yet)', () => {
		const kp = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const account = new sdk.Account(kp.publicKey(), '1');
		const tx = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: sdk.Networks.TESTNET,
			timebounds: { minTime: 1, maxTime: 2000000000 },
		})
			.addOperation(
				sdk.Operation.createAccount({ destination, startingBalance: '10' }),
			)
			.build();
		tx.sign(kp);
		const check = extractMemoCheckFromXdr(tx.toXDR(), sdk.Networks.TESTNET);
		expect(check.destinations).not.toContain(destination);
		expect(check.destinations).toEqual([]);
	});

	it('blocks submit when destination requires memo and XDR has none', async () => {
		const { xdr, destination, passphrase } = buildPaymentXdr({ withMemo: false });
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.includes(`/accounts/${destination}`)) {
				return {
					data: { 'config.memo_required': 'MQ==' },
					data_attr: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.submitAndResolve(xdr, { networkPassphrase: passphrase }),
		).rejects.toBeInstanceOf(MemoRequiredError);
	});

	it('refuses when destination account is 404 (closes SEP-29 TOCTOU)', async () => {
		const { xdr, destination, passphrase } = buildPaymentXdr({ withMemo: false });
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.includes(`/accounts/${destination}`)) {
				const err = new Error('Not Found') as Error & { statusCode: number };
				err.statusCode = 404;
				throw err;
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.submitAndResolve(xdr, { networkPassphrase: passphrase }),
		).rejects.toMatchObject({
			kind: 'destination_not_found',
			statusCode: 404,
		});
		await expect(
			transport.submitAndResolve(xdr, { networkPassphrase: passphrase }),
		).rejects.toThrow(/does not exist on this Horizon|HTTP 404/);
	});

	it('refuses submit when Horizon network_passphrase mismatches credential', async () => {
		const { xdr, passphrase } = buildPaymentXdr({ withMemo: true });
		const httpRequest = makeHttpMock(async () => ({
			network_passphrase: 'Public Global Stellar Network ; September 2015',
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.submitAndResolve(xdr, { networkPassphrase: passphrase }),
		).rejects.toMatchObject({ kind: 'network_mismatch' });
	});
});

describe('hash binding to XDR', () => {
	it('throws hash_mismatch when expectedHash differs', async () => {
		const { xdr, passphrase } = buildPaymentXdr({ withMemo: true });
		const transport = new HorizonTransport({
			httpRequest: async () => ({ network_passphrase: passphrase }),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.submitAndResolve(xdr, {
				networkPassphrase: passphrase,
				expectedHash: '00'.repeat(32),
			}),
		).rejects.toMatchObject({ kind: 'hash_mismatch' });
	});

	it('looks up the derived hash on uncertain outcomes', async () => {
		const { xdr, hash, destination, passphrase } = buildPaymentXdr({ withMemo: false });
		const derived = hashFromXdr(xdr, passphrase);
		expect(derived).toBe(hash);

		let posted = false;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			// Account exists and does not require a memo (SEP-29 must pass before submit).
			if (url.includes(`/accounts/${destination}`)) {
				return { id: destination, data: {}, data_attr: {} };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posted = true;
				return {
					statusCode: 504,
					body: { title: 'Timeout' },
					headers: {},
				};
			}
			if (url.includes(`/transactions/${derived}`)) {
				// Pre-submit idempotency lookup 404s until POST (finding 26).
				if (!posted) {
					return { statusCode: 404, body: {}, headers: {} };
				}
				return {
					statusCode: 200,
					body: { successful: true, hash: derived },
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			expectedHash: derived,
		});
		expect(result.submit.kind).toBe('timeout');
		expect(result.lookup?.found).toBe(true);
		expect(result.settled).toBe(true);
		expect(result.derivedHash).toBe(derived);
		expect(httpRequest.mock.calls.some((c) => String(c[0].url).includes(derived))).toBe(true);
	});

	it('maps async tx_status TRY_AGAIN_LATER', () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const o = transport.classifySubmitResponse(503, { tx_status: 'TRY_AGAIN_LATER' });
		expect(o.kind).toBe('try_again_later');
	});
});

describe('F07 lookup identity (flow-probes delayedMismatchedLookup)', () => {
	it('lookupResponseMatchesIdentity requires overlapping hash fields', () => {
		const a = 'aa'.repeat(32);
		const b = 'bb'.repeat(32);
		const c = 'cc'.repeat(32);
		expect(lookupResponseMatchesIdentity({ hash: a, successful: true }, [a])).toBe(true);
		expect(lookupResponseMatchesIdentity({ hash: b, successful: true }, [a])).toBe(false);
		expect(lookupResponseMatchesIdentity({ successful: true }, [a])).toBe(false);
		expect(
			lookupResponseMatchesIdentity(
				{
					hash: b,
					successful: true,
					inner_transaction: { hash: a },
					fee_bump_transaction: { hash: b },
				},
				[a, b],
			),
		).toBe(true);
		expect(
			lookupResponseMatchesIdentity(
				{ hash: c, successful: true, inner_transaction: { hash: c } },
				[a, b],
			),
		).toBe(false);
	});

	it('wrong-hash HTTP 200 recovery body does not settle (delayedMismatchedLookup)', async () => {
		const { xdr, hash, passphrase } = buildPaymentXdr({ withMemo: true });
		const foreignHash = 'ff'.repeat(32);
		expect(foreignHash).not.toBe(hash);

		let posted = false;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posted = true;
				return { statusCode: 504, body: { title: 'Timeout' }, headers: {} };
			}
			if (url.includes(`/transactions/${hash}`)) {
				if (!posted) {
					return { statusCode: 404, body: {}, headers: {} };
				}
				// Provider/intermediary returns another successful tx (F07 repro).
				return {
					statusCode: 200,
					body: { successful: true, hash: foreignHash, ledger: 99 },
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('timeout');
		expect(result.lookup?.found).toBe(false);
		expect(result.settled).toBe(false);
		expect(result.alreadyOnLedger).toBeFalsy();
	});

	it('mismatched prior-lookup successful body does not set alreadyOnLedger', async () => {
		const { xdr, hash, passphrase } = buildPaymentXdr({ withMemo: true });
		const foreignHash = 'ee'.repeat(32);
		let postCount = 0;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.includes(`/transactions/${hash}`) && opts.method !== 'POST') {
				return {
					statusCode: 200,
					body: { successful: true, hash: foreignHash, ledger: 1 },
					headers: {},
				};
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				postCount += 1;
				return {
					statusCode: 200,
					body: { successful: true, hash, ledger: 2 },
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(postCount).toBe(1);
		expect(result.alreadyOnLedger).toBeFalsy();
		expect(result.settled).toBe(true);
		expect(result.submit.kind).toBe('success');
	});

	it('fee-bump recovery settles when outer hash is returned for inner lookup', async () => {
		const kp = sdk.Keypair.random();
		const feeKp = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const account = new sdk.Account(kp.publicKey(), '1');
		const inner = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: sdk.Networks.TESTNET,
			timebounds: { minTime: 1, maxTime: 2000000000 },
		})
			.addOperation(
				sdk.Operation.payment({
					destination: dest,
					asset: sdk.Asset.native(),
					amount: '1',
				}),
			)
			.addMemo(sdk.Memo.text('fb-f07'))
			.build();
		inner.sign(kp);
		const bump = sdk.TransactionBuilder.buildFeeBumpTransaction(
			feeKp,
			'300',
			inner,
			sdk.Networks.TESTNET,
		);
		bump.sign(feeKp);
		const xdr = bump.toXDR();
		const passphrase = sdk.Networks.TESTNET;
		const { envelopeHash, lookupHash } = hashesFromXdr(xdr, passphrase);
		expect(lookupHash).not.toBe(envelopeHash);

		let posted = false;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posted = true;
				return { statusCode: 504, body: { title: 'Timeout' }, headers: {} };
			}
			if (url.includes(`/transactions/${lookupHash}`)) {
				if (!posted) {
					return { statusCode: 404, body: {}, headers: {} };
				}
				// Horizon fee-bump resource: top-level hash is outer; nested carries both.
				return {
					statusCode: 200,
					body: {
						successful: true,
						hash: envelopeHash,
						fee_bump_transaction: { hash: envelopeHash },
						inner_transaction: { hash: lookupHash },
					},
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('timeout');
		expect(result.lookup?.found).toBe(true);
		expect(result.settled).toBe(true);
		expect(result.derivedHash).toBe(lookupHash);
		expect(result.envelopeHash).toBe(envelopeHash);
	});

	it('lookupByHash alone rejects foreign successful body for the requested hash', async () => {
		const want = '11'.repeat(32);
		const foreign = '22'.repeat(32);
		const httpRequest = makeHttpMock(async () => ({
			statusCode: 200,
			body: { successful: true, hash: foreign },
			headers: {},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.lookupByHash(want, { allowedHashes: [want] });
		expect(result.found).toBe(false);
		expect(result.successful).toBeUndefined();
	});
});

describe('lint-safe request errors', () => {
	it('surfaces statusCode and JSON body from Axios-shaped failures', async () => {
		const httpRequest = makeHttpMock(async () => {
			const err = new Error('boom') as Error & {
				response: { status: number; data: unknown };
			};
			err.response = { status: 503, data: { detail: 'unavailable' } };
			throw err;
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(transport.getAccount(G_TEST)).rejects.toMatchObject({
			statusCode: 503,
			kind: 'server_error',
			body: { detail: 'unavailable' },
		});
		expect(HorizonTransportError).toBeTruthy();
	});
});

describe('guards that decide a payment outcome', () => {
	function checkPaidTransport(records: Record<string, unknown>[]) {
		const httpRequest = makeHttpMock(async () => ({ _embedded: { records } }));
		return new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
	}

	function inboundPayment(overrides: Record<string, unknown> = {}) {
		return {
			id: '101',
			paging_token: '101',
			type: 'payment',
			from: G_SEND,
			to: G_TEST,
			asset_type: 'native',
			amount: '5.0000000',
			transaction_successful: true,
			transaction_hash: 'ab'.repeat(32),
			created_at: new Date().toISOString(),
			...overrides,
		};
	}

	it('Check Paid matches the exact amount only, not a larger payment', async () => {
		const exact = await checkPaidTransport([inboundPayment()]).checkPaid({
			accountId: G_TEST,
			amount: '5',
			assetCode: 'XLM',
		});
		expect(exact.paid).toBe(true);

		const overpaid = await checkPaidTransport([inboundPayment({ amount: '7.0000000' })]).checkPaid({
			accountId: G_TEST,
			amount: '5',
			assetCode: 'XLM',
		});
		expect(overpaid.paid).toBe(false);
	});

	it('Check Paid ignores a payment from a failed transaction', async () => {
		const result = await checkPaidTransport([
			inboundPayment({ transaction_successful: false }),
		]).checkPaid({ accountId: G_TEST, amount: '5', assetCode: 'XLM' });
		expect(result.paid).toBe(false);
	});

	it('memo id 0 does not satisfy a destination that requires a memo', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const tx = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '1'), {
			fee: '100',
			networkPassphrase: sdk.Networks.TESTNET,
			timebounds: { minTime: 1, maxTime: 2000000000 },
		})
			.addOperation(
				sdk.Operation.payment({ destination, asset: sdk.Asset.native(), amount: '1' }),
			)
			.addMemo(sdk.Memo.id('0'))
			.build();
		tx.sign(source);
		const xdr = tx.toXDR();
		expect(extractMemoCheckFromXdr(xdr, sdk.Networks.TESTNET).hasMemo).toBe(false);

		let posts = 0;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (opts.method === 'POST') {
				posts += 1;
				return { statusCode: 200, body: { successful: true, hash: 'x' }, headers: {} };
			}
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: sdk.Networks.TESTNET };
			}
			if (url.includes(`/accounts/${destination}`)) {
				return { data: { 'config.memo_required': 'MQ==' }, data_attr: {} };
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(
			transport.submitAndResolve(xdr, { networkPassphrase: sdk.Networks.TESTNET }),
		).rejects.toBeInstanceOf(MemoRequiredError);
		expect(posts).toBe(0);
	});

	it('a 200 success whose hash belongs to another transaction never settles as success', async () => {
		const { xdr, hash, passphrase } = buildPaymentXdr({ withMemo: true });
		const foreignHash = 'cd'.repeat(32);
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				return {
					statusCode: 200,
					body: { successful: true, hash: foreignHash, ledger: 3 },
					headers: {},
				};
			}
			if (url.includes('/transactions/') && opts.method !== 'POST') {
				return { statusCode: 404, body: { status: 404 }, headers: {} };
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		// Uncertain, not a hash mismatch thrown after the POST: the lookup of our hash runs.
		expect(result.settled).toBe(false);
		expect(result.submit.kind).toBe('unknown');
		const postIndex = httpRequest.mock.calls.findIndex(
			(call) => String(call[0].url).endsWith('/transactions') && call[0].method === 'POST',
		);
		const lookupsAfterPost = httpRequest.mock.calls
			.slice(postIndex + 1)
			.filter((call) => String(call[0].url).includes(`/transactions/${hash}`));
		expect(lookupsAfterPost.length).toBe(1);
	});

	it('a payment already on ledger is reported as a duplicate and not posted again', async () => {
		const { xdr, hash, passphrase } = buildPaymentXdr({ withMemo: true });
		let posts = 0;
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posts += 1;
				return {
					statusCode: 400,
					body: {
						title: 'Transaction Failed',
						extras: { result_codes: { transaction: 'tx_bad_seq' } },
					},
					headers: {},
				};
			}
			if (url.includes(`/transactions/${hash}`)) {
				return {
					statusCode: 200,
					body: { successful: true, hash, ledger: 9 },
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(posts).toBe(0);
		expect(result.submit.kind).toBe('duplicate');
		expect(result.alreadyOnLedger).toBe(true);
		expect(result.settled).toBe(false);
	});

	it('polling three full pages advances the cursor and returns each payment once', async () => {
		const all = Array.from({ length: 6 }, (_, n) => ({
			paging_token: String(1000 + n),
			type: 'payment',
			to: G_TEST,
			amount: String(n + 1),
		}));
		const cursorsSeen: string[] = [];
		const httpRequest = makeHttpMock(async (opts) => {
			const qs = (opts.qs ?? {}) as Record<string, unknown>;
			const cursor = String(qs.cursor ?? '0');
			cursorsSeen.push(cursor);
			const start = all.findIndex((r) => BigInt(r.paging_token) > BigInt(cursor));
			const records = start === -1 ? [] : all.slice(start, start + 2);
			return { _embedded: { records } };
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const polled = await transport.pollPayments(G_TEST, '999', 2, { maxPages: 3 });
		const tokens = polled.records.map((r) => String(r.paging_token));
		expect(tokens).toEqual(['1000', '1001', '1002', '1003', '1004', '1005']);
		expect(new Set(tokens).size).toBe(tokens.length);
		expect(polled.nextCursor).toBe('1005');
		expect(cursorsSeen).toEqual(['999', '1001', '1003']);
	});
});
