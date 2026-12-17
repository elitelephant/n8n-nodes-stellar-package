/**
 * Contract rows (invoke_host_function) can list several balance changes: to the
 * watched account, to third parties, to other muxed customers of the same G
 * address, and same-operation clawbacks or burns. The Trigger item must describe
 * only what the watched account received, and Check Paid must agree with it on
 * which changes are the watched account's and how clawbacks net them.
 *
 * Fake Horizon only: synthetic rows shaped like public Testnet rows, no network.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import {
	HorizonTransport,
	amountToStroops,
	enrichPaymentRecord,
	enrichPaymentRecords,
	isInboundToAccount,
	matchInvokeHostTransfer,
	resolveAccountRef,
} from '../transport/horizonTransport';

const G_WATCHED = sdk.Keypair.random().publicKey();
const G_SENDER = sdk.Keypair.random().publicKey();
const G_THIRD = sdk.Keypair.random().publicKey();
const G_ISSUER = sdk.Keypair.random().publicKey();
const G_LOOKALIKE_ISSUER = sdk.Keypair.random().publicKey();
const POOL = 'CCBX3NZTCQLQFSPG7HBOKL4P2RVPOPVFHDNRTOSCCJWBTPL2GHEH7RQS';

function muxed(g: string, id: string): string {
	return new sdk.MuxedAccount(new sdk.Account(g, '0'), id).accountId();
}
const M_777 = muxed(G_WATCHED, '777');
const M_888 = muxed(G_WATCHED, '888');

type Change = Record<string, unknown>;

const native = (type: string, from: string | undefined, to: string, amount: string, extra: Change = {}) => ({
	asset_type: 'native',
	type,
	...(from ? { from } : {}),
	to,
	amount,
	...extra,
});
const usdc = (
	type: string,
	from: string | undefined,
	to: string | undefined,
	amount: string,
	issuer = G_ISSUER,
	extra: Change = {},
) => ({
	asset_type: 'credit_alphanum4',
	asset_code: 'USDC',
	asset_issuer: issuer,
	type,
	...(from ? { from } : {}),
	...(to ? { to } : {}),
	amount,
	...extra,
});

let token = 1000;
function row(changes: Change[], createdAt = new Date().toISOString()) {
	token += 1;
	return {
		id: String(token),
		paging_token: String(token),
		type: 'invoke_host_function',
		transaction_successful: true,
		created_at: createdAt,
		source_account: G_SENDER,
		asset_balance_changes: changes,
		transaction: { hash: 'ab'.repeat(32), created_at: createdAt, successful: true },
	};
}

const rows = {
	largeTransferToThirdPartyFirst: row([
		native('transfer', G_SENDER, G_THIRD, '1000.0000000'),
		native('transfer', G_SENDER, G_WATCHED, '0.0100000'),
	]),
	lookAlikeAssetToThirdPartyFirst: row([
		usdc('transfer', G_SENDER, G_THIRD, '1000.0000000', G_LOOKALIKE_ISSUER),
		native('transfer', G_SENDER, G_WATCHED, '0.0100000'),
	]),
	mintToThirdPartyFirst: row([
		usdc('mint', undefined, G_THIRD, '1000.0000000', G_LOOKALIKE_ISSUER),
		native('transfer', G_SENDER, G_WATCHED, '0.0100000'),
	]),
	otherCustomerFirst: row([
		native('transfer', G_SENDER, G_WATCHED, '5.0000000', { destination_muxed_id: '888' }),
		native('transfer', G_SENDER, G_WATCHED, '0.0100000', { destination_muxed_id: '777' }),
	]),
	otherCustomerSecond: row([
		native('transfer', G_SENDER, G_WATCHED, '0.0100000', { destination_muxed_id: '777' }),
		native('transfer', G_SENDER, G_WATCHED, '5.0000000', { destination_muxed_id: '888' }),
	]),
	swapOutThenIn: row([
		native('transfer', G_WATCHED, POOL, '1.0000000'),
		usdc('transfer', POOL, G_WATCHED, '0.5894590'),
	]),
	clawedInFull: row([
		usdc('transfer', G_SENDER, G_WATCHED, '10.0000000'),
		usdc('clawback', G_WATCHED, undefined, '10.0000000'),
	]),
	clawedInPart: row([
		usdc('transfer', G_SENDER, G_WATCHED, '10.0000000'),
		usdc('clawback', G_WATCHED, undefined, '4.0000000'),
	]),
	burnedInPart: row([
		usdc('transfer', G_SENDER, G_WATCHED, '10.0000000'),
		usdc('burn', G_WATCHED, undefined, '4.0000000'),
	]),
	clawbackFromAnotherAccount: row([
		usdc('transfer', G_SENDER, G_WATCHED, '10.0000000'),
		usdc('clawback', G_THIRD, undefined, '10.0000000'),
	]),
};

function enrichFor(watched: string, op: Record<string, unknown>) {
	return enrichPaymentRecords(op, resolveAccountRef(watched));
}

describe('contract row: the item describes the watched account\'s own change', () => {
	it('reports the watched account\'s transfer when a larger transfer to another account is listed first', () => {
		const items = enrichFor(G_WATCHED, rows.largeTransferToThirdPartyFirst);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			amount: '0.0100000',
			asset_type: 'native',
			from: G_SENDER,
			to: G_WATCHED,
		});
	});

	it('reports the native asset when a look-alike asset to another account is listed first', () => {
		const items = enrichFor(G_WATCHED, rows.lookAlikeAssetToThirdPartyFirst);
		expect(items).toHaveLength(1);
		expect(items[0]!.asset_type).toBe('native');
		expect(items[0]!.asset_code).toBeUndefined();
		expect(items[0]!.asset_issuer).toBeUndefined();
		expect(items[0]!.amount).toBe('0.0100000');
	});

	it('reports the own transfer and its sender when a mint to another account is listed first', () => {
		const items = enrichFor(G_WATCHED, rows.mintToThirdPartyFirst);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ amount: '0.0100000', asset_type: 'native', from: G_SENDER });
	});

	it('muxed watcher: reports the change to its own muxed id when another customer is listed first', () => {
		const items = enrichFor(M_777, rows.otherCustomerFirst);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			amount: '0.0100000',
			to: G_WATCHED,
			to_muxed_id: '777',
			to_muxed: M_777,
		});
	});

	it('muxed watcher: reports its own change when it is listed second', () => {
		const items = enrichFor(M_888, rows.otherCustomerSecond);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ amount: '5.0000000', to_muxed_id: '888', to_muxed: M_888 });
	});

	it('G watcher paid twice in one row gets one item per own change, told apart by change index', () => {
		const items = enrichFor(G_WATCHED, rows.otherCustomerFirst);
		expect(items.map((i) => i.amount)).toEqual(['5.0000000', '0.0100000']);
		expect(items.map((i) => i.asset_balance_change_index)).toEqual([0, 1]);
		expect(items.map((i) => i.to_muxed_id)).toEqual(['888', '777']);
		expect(new Set(items.map((i) => i.paging_token)).size).toBe(1);
	});

	it('swap row: reports the asset received, not the asset sent out first', () => {
		const items = enrichFor(G_WATCHED, rows.swapOutThenIn);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({
			amount: '0.5894590',
			asset_type: 'credit_alphanum4',
			asset_code: 'USDC',
			asset_issuer: G_ISSUER,
			from: POOL,
			to: G_WATCHED,
		});
	});

	it('keeps Horizon\'s full balance change list on the item', () => {
		const items = enrichFor(G_WATCHED, rows.largeTransferToThirdPartyFirst);
		expect(items[0]!.asset_balance_changes).toEqual(rows.largeTransferToThirdPartyFirst.asset_balance_changes);
	});

	it('without a watched account the single legacy record is returned', () => {
		const op = rows.largeTransferToThirdPartyFirst;
		expect(enrichPaymentRecords(op)).toEqual([enrichPaymentRecord(op)]);
	});
});

describe('contract row: same-operation clawback and burn', () => {
	it('a transfer clawed back in full in the same operation gives no item', () => {
		expect(enrichFor(G_WATCHED, rows.clawedInFull)).toEqual([]);
	});

	it('a partly clawed transfer gives one item with the net amount', () => {
		const items = enrichFor(G_WATCHED, rows.clawedInPart);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ amount: '6.0000000', asset_code: 'USDC' });
	});

	it('a burn from the watched account nets the same way', () => {
		const items = enrichFor(G_WATCHED, rows.burnedInPart);
		expect(items).toHaveLength(1);
		expect(items[0]!.amount).toBe('6.0000000');
	});

	it('a clawback from another account does not net the watched account\'s transfer', () => {
		const items = enrichFor(G_WATCHED, rows.clawbackFromAnotherAccount);
		expect(items).toHaveLength(1);
		expect(items[0]!.amount).toBe('10.0000000');
	});
});

describe('contract row: Trigger filter, Trigger item and Check Paid agree', () => {
	const cases: Array<[string, string, Record<string, unknown>]> = [
		['G', G_WATCHED, rows.largeTransferToThirdPartyFirst],
		['G', G_WATCHED, rows.lookAlikeAssetToThirdPartyFirst],
		['G', G_WATCHED, rows.mintToThirdPartyFirst],
		['M+777', M_777, rows.otherCustomerFirst],
		['M+888', M_888, rows.otherCustomerFirst],
		['M+777', M_777, rows.otherCustomerSecond],
		['M+888', M_888, rows.otherCustomerSecond],
		['G', G_WATCHED, rows.swapOutThenIn],
		['G', G_WATCHED, rows.clawedInPart],
		['G', G_WATCHED, rows.clawbackFromAnotherAccount],
	];
	for (const [label, watched, op] of cases) {
		it(`every emitted item is an amount Check Paid accepts, and nothing else is (${label}, row ${String(op.paging_token)})`, () => {
			const ref = resolveAccountRef(watched);
			const items = enrichPaymentRecords(op, ref);
			expect(isInboundToAccount(op, ref.horizonAccountId, ref)).toBe(true);
			expect(items.length).toBeGreaterThan(0);
			for (const item of items) {
				const isNative = item.asset_type === 'native';
				const code = isNative ? '' : String(item.asset_code);
				const issuer = isNative ? '' : String(item.asset_issuer);
				expect(
					matchInvokeHostTransfer(op, ref, amountToStroops(String(item.amount)), isNative, code, issuer),
				).toBe(true);
			}
			for (const raw of op.asset_balance_changes as Change[]) {
				if (items.some((i) => i.amount === raw.amount && i.asset_type === raw.asset_type)) continue;
				const isNative = raw.asset_type === 'native';
				expect(
					matchInvokeHostTransfer(
						op,
						ref,
						amountToStroops(String(raw.amount)),
						isNative,
						isNative ? '' : String(raw.asset_code),
						isNative ? '' : String(raw.asset_issuer),
					),
					`Check Paid must not accept ${String(raw.amount)} (not the watched account's)`,
				).toBe(false);
			}
		});
	}

	it('fully clawed row: still inbound for the filter, no item, and Check Paid says not paid', () => {
		const ref = resolveAccountRef(G_WATCHED);
		const op = rows.clawedInFull;
		expect(isInboundToAccount(op, ref.horizonAccountId, ref)).toBe(true);
		expect(enrichPaymentRecords(op, ref)).toEqual([]);
		expect(matchInvokeHostTransfer(op, ref, amountToStroops('10'), false, 'USDC', G_ISSUER)).toBe(false);
	});

	it('a row with no change to the watched account is not inbound and gives no item', () => {
		const ref = resolveAccountRef(M_777);
		const op = row([native('transfer', G_SENDER, G_WATCHED, '5.0000000', { destination_muxed_id: '888' })]);
		expect(isInboundToAccount(op, ref.horizonAccountId, ref)).toBe(false);
		expect(enrichPaymentRecords(op, ref)).toEqual([]);
	});
});

function transportServing(handler: (qs: Record<string, unknown>) => unknown) {
	const httpRequest = vi.fn(async (opts: Record<string, unknown>) =>
		handler((opts.qs ?? {}) as Record<string, unknown>),
	);
	return new HorizonTransport({
		httpRequest: httpRequest as never,
		horizonUrl: 'https://horizon-testnet.stellar.org',
	});
}

describe('Trigger polling paths emit the watched account\'s own change', () => {
	const page = (...records: unknown[]) => ({ _embedded: { records } });

	it('cursor path', async () => {
		const op = rows.largeTransferToThirdPartyFirst;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(G_WATCHED, '1', 200, { maxPages: 1 });
		expect(out.records.map((r) => r.amount)).toEqual(['0.0100000']);
		expect(out.records[0]!.to).toBe(G_WATCHED);
	});

	it('catch-up path on the first poll', async () => {
		const op = rows.mintToThirdPartyFirst;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(G_WATCHED, undefined, 200);
		expect(out.records.map((r) => r.amount)).toEqual(['0.0100000']);
		expect(out.nextCursor).toBe(op.paging_token);
	});

	it('Fetch Test Event', async () => {
		const op = rows.otherCustomerFirst;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(M_777, undefined, 200, { sampleOnly: true });
		expect(out.records).toHaveLength(1);
		expect(out.records[0]).toMatchObject({ amount: '0.0100000', to_muxed_id: '777' });
	});

	it('a row with two own changes gives two items and the cursor moves past the row once', async () => {
		const op = rows.otherCustomerFirst;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(G_WATCHED, '1', 200, { maxPages: 1 });
		expect(out.records.map((r) => r.amount)).toEqual(['5.0000000', '0.0100000']);
		expect(out.records.map((r) => r.asset_balance_change_index)).toEqual([0, 1]);
		expect(out.records.map((r) => r.paging_token)).toEqual([op.paging_token, op.paging_token]);
		expect(out.nextCursor).toBe(op.paging_token);
	});

	it('Fetch Test Event on a row with two own changes gives one item: the first own change', async () => {
		const op = rows.otherCustomerFirst;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(G_WATCHED, undefined, 200, { sampleOnly: true });
		expect(out.records).toHaveLength(1);
		expect(out.records[0]).toMatchObject({ amount: '5.0000000', asset_balance_change_index: 0 });
	});

	it('a fully clawed-back row gives no item on the cursor and catch-up paths, and the cursor still moves', async () => {
		const op = rows.clawedInFull;
		const t = transportServing(() => page(op));
		const cursorRun = await t.pollPayments(G_WATCHED, '1', 200, { maxPages: 1 });
		expect(cursorRun.records).toEqual([]);
		expect(cursorRun.nextCursor).toBe(op.paging_token);
		const firstRun = await t.pollPayments(G_WATCHED, undefined, 200);
		expect(firstRun.records).toEqual([]);
		expect(firstRun.nextCursor).toBe(op.paging_token);
	});

	it('a partly clawed-back row gives one item with the net amount on the cursor path', async () => {
		const op = rows.clawedInPart;
		const t = transportServing(() => page(op));
		const out = await t.pollPayments(G_WATCHED, '1', 200, { maxPages: 1 });
		expect(out.records.map((r) => r.amount)).toEqual(['6.0000000']);
	});
});
