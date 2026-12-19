/**
 * Get Payments for an M-address (a muxed customer of a G account) reads older
 * Horizon pages until it has Limit payments to that customer, the history
 * ends, or it has read 20 pages. Before, it read one page of Limit rows of the
 * whole G account and then kept the customer's rows, so a customer whose
 * payments were not among the newest Limit rows of the account got none.
 *
 * Paging fake Horizon (order=desc, cursor, limit) over the n8n httpRequest
 * signature; no network.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { TESTNET } from './helpers/scriptedHorizon';

type Op = Record<string, unknown>;

const G = sdk.Keypair.random().publicKey();
const OTHER = sdk.Keypair.random().publicKey();
const THIRD = sdk.Keypair.random().publicKey();
const muxed = (id: string) => new sdk.MuxedAccount(new sdk.Account(G, '0'), id).accountId();
const M7 = muxed('7');
const M8 = muxed('8');

function payment(token: number, opts: { muxedId?: string; amount?: string } = {}): Op {
	const op: Op = {
		id: String(token),
		paging_token: String(token),
		type: 'payment',
		type_i: 1,
		created_at: '2026-12-15T16:00:00Z',
		transaction_successful: true,
		transaction_hash: token.toString(16).padStart(64, '0'),
		source_account: OTHER,
		from: OTHER,
		to: G,
		asset_type: 'native',
		amount: opts.amount ?? '1.0000000',
		transaction: { memo: `m-${token}`, memo_type: 'text' },
		_links: { self: { href: `https://horizon-testnet.stellar.org/operations/${token}` } },
	};
	if (opts.muxedId) {
		op.to_muxed = muxed(opts.muxedId);
		op.to_muxed_id = opts.muxedId;
	}
	return op;
}

/**
 * `total` operations, newest first (paging_token total..1). `customer` maps a
 * position (0 = newest) to the muxed id the payment went to.
 */
function history(total: number, customer: Record<number, string>, extra: Record<number, Op> = {}): Op[] {
	return Array.from({ length: total }, (_, pos) => {
		const token = total - pos;
		if (extra[pos]) return { ...extra[pos], id: String(token), paging_token: String(token) };
		return payment(token, { muxedId: customer[pos] });
	});
}

function pagingHorizon(ops: Op[], opts: { missing?: boolean } = {}) {
	const pages: Array<Record<string, unknown>> = [];
	const fn = async (req: Record<string, unknown>) => {
		const url = new URL(String(req.url ?? ''));
		const path = url.pathname.replace(/^\/+/, '');
		if (path === '') return { network_passphrase: TESTNET };
		if (/^accounts\/[^/]+\/payments$/.test(path)) {
			const qs = (req.qs ?? {}) as Record<string, unknown>;
			pages.push({ ...qs });
			if (opts.missing) {
				const err = new Error('Not Found') as Error & { statusCode?: number; response?: unknown };
				err.statusCode = 404;
				err.response = { statusCode: 404, body: { status: 404, title: 'Resource Missing' } };
				throw err;
			}
			if (qs.order !== 'desc') throw new Error('pagingHorizon: only order=desc is served');
			const limit = Number(qs.limit ?? 10);
			const cursor = qs.cursor != null ? Number(qs.cursor) : Infinity;
			const records = ops.filter((op) => Number(op.paging_token) < cursor).slice(0, limit);
			return { _links: { self: { href: 'x' } }, _embedded: { records } };
		}
		throw new Error(`pagingHorizon: unexpected ${url.href}`);
	};
	return Object.assign(fn, { pages });
}

async function getPayments(
	http: ReturnType<typeof pagingHorizon>,
	accountId: string,
	limit: number,
	extra: Record<string, unknown> = {},
) {
	const params: Record<string, unknown> = { operation: 'getPayments', accountId, limit, ...extra };
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (name in params) return params[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected param ${name}`);
		},
		getCredentials: async () => ({
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET,
		}),
		getNode: () => ({ name: 'Stellar', typeVersion: 2 }),
		continueOnFail: () => false,
		helpers: { httpRequest: http },
	};
	const out = await new StellarV1().execute.call(ctx as never);
	return out[0]!.map((item) => item.json as Record<string, unknown>);
}

// Customer 7's six payments sit on pages 2 and 3 of a 600-payment history.
const CUSTOMER_7 = { 250: '7', 300: '7', 350: '7', 450: '7', 500: '7', 550: '7', 10: '8', 260: '8' };
const tokensOf = (rows: Array<Record<string, unknown>>) => rows.map((r) => Number(r.paging_token));

describe('Get Payments for an M-address reads older pages', () => {
	it('Limit 5 returns the customer\'s 5 newest payments from pages 2 and 3', async () => {
		const http = pagingHorizon(history(600, CUSTOMER_7));
		const rows = await getPayments(http, M7, 5);
		expect(tokensOf(rows)).toEqual([350, 300, 250, 150, 100]);
		expect(rows.every((r) => r.to === G)).toBe(true);
	});

	it('Limit 12 and Limit 200 return all 6 of the customer\'s payments, newest first', async () => {
		for (const limit of [12, 200]) {
			const http = pagingHorizon(history(600, CUSTOMER_7));
			const rows = await getPayments(http, M7, limit);
			expect(tokensOf(rows), `Limit ${limit}`).toEqual([350, 300, 250, 150, 100, 50]);
		}
	});

	it('keeps another customer of the same G apart', async () => {
		const http = pagingHorizon(history(600, CUSTOMER_7));
		const rows = await getPayments(http, M8, 5);
		expect(tokensOf(rows)).toEqual([590, 340]);
	});

	it('reads 200 payments per page, newest first, with the transaction joined for the memo', async () => {
		const http = pagingHorizon(history(600, CUSTOMER_7));
		const rows = await getPayments(http, M7, 5, { simplify: false });
		expect(http.pages.map((p) => [p.limit, p.order, p.join, p.cursor])).toEqual([
			[200, 'desc', 'transactions', undefined],
			[200, 'desc', 'transactions', '401'],
			[200, 'desc', 'transactions', '201'],
		]);
		expect((rows[0]!.transaction as Record<string, unknown>).memo).toBe('m-350');
		expect(rows[0]!.amount).toBe('1.0000000');
		expect(rows[0]!.from).toBe(OTHER);
	});

	it('stops when the history ends and returns what it found', async () => {
		const http = pagingHorizon(history(250, { 10: '7', 240: '7' }));
		const rows = await getPayments(http, M7, 5);
		expect(tokensOf(rows)).toEqual([240, 10]);
		expect(http.pages).toHaveLength(2);
	});

	it('stops at an empty page', async () => {
		const http = pagingHorizon(history(400, { 5: '7' }));
		const rows = await getPayments(http, M7, 5);
		expect(tokensOf(rows)).toEqual([395]);
		expect(http.pages).toHaveLength(3);
	});

	it('fails after 20 pages without Limit payments, naming the pages read and the count found', async () => {
		const http = pagingHorizon(history(4400, { 3: '7' }));
		await expect(getPayments(http, M7, 5)).rejects.toThrow(
			/read the newest 20 pages \(4000 payments\)[^]*found 1 of the 5 payments/,
		);
		expect(http.pages).toHaveLength(20);
	});

	it('for a G-address still sends one request with Limit and returns that page', async () => {
		const http = pagingHorizon(history(600, CUSTOMER_7));
		const rows = await getPayments(http, G, 12);
		expect(http.pages).toEqual([{ order: 'desc', limit: 12, join: 'transactions' }]);
		expect(tokensOf(rows)).toEqual(Array.from({ length: 12 }, (_, i) => 600 - i));
	});

	it('answers a missing account with the same error for an M-address as for its G-address', async () => {
		const errorFor = async (accountId: string) => {
			try {
				await getPayments(pagingHorizon([], { missing: true }), accountId, 5);
				return 'no error';
			} catch (error) {
				return error instanceof Error ? error.message : String(error);
			}
		};
		const forG = await errorFor(G);
		expect(forG).not.toBe('no error');
		expect(await errorFor(M7)).toBe(forG);
	});

	it('reports a contract row by the change to the customer, not by a larger change to someone else listed first', async () => {
		const forged: Op = {
			type: 'invoke_host_function',
			type_i: 24,
			created_at: '2026-12-15T16:00:00Z',
			transaction_successful: true,
			transaction_hash: 'cd'.repeat(32),
			source_account: OTHER,
			transaction: { memo: 'forged', memo_type: 'text' },
			asset_balance_changes: [
				{ asset_type: 'native', type: 'transfer', from: OTHER, to: THIRD, amount: '1000.0000000' },
				{
					asset_type: 'native',
					type: 'transfer',
					from: OTHER,
					to: G,
					amount: '0.0100000',
					destination_muxed_id: '7',
				},
			],
		};
		const http = pagingHorizon(history(300, {}, { 2: forged }));
		const rows = await getPayments(http, M7, 5);
		expect(rows).toHaveLength(1);
		expect(rows[0]!.amount).toBe('0.0100000');
		expect(rows[0]!.to).toBe(G);
	});
});
