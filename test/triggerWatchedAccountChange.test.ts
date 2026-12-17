/**
 * Trigger: for a contract row (invoke_host_function) with several balance
 * changes, the emitted item shows the change to the watched account, wherever
 * it is listed. A third party can list a large transfer or mint to someone
 * else first; the item must still say what the watched account received.
 *
 * Fixtures: public Testnet ledger data saved in test/fixtures. The poll runs
 * against a fake Horizon page with this row (catch-up path), not against a
 * live account inside n8n.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarInboundTrigger } from '../nodes/StellarInboundTrigger/StellarInboundTrigger.node';
import fixtureJson from './fixtures/contractRowOwnChangeFirst.json' with { type: 'json' };
import laterJson from './fixtures/contractRowsOwnChangeLater.json' with { type: 'json' };
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';

type BalanceChange = {
	to: string;
	amount: string;
	asset_type?: string;
	asset_code?: string;
	destination_muxed_id?: string;
	to_muxed_id?: string;
};
type Row = {
	created_at: string;
	transaction: { created_at: string };
	asset_balance_changes: BalanceChange[];
};
type Case = {
	name: string;
	record: Row;
	watchedAccountG: string;
	watchedMuxId: string | null;
};

async function pollOnce(testCase: Case) {
	const watched = testCase.watchedMuxId
		? new sdk.MuxedAccount(
				new sdk.Account(testCase.watchedAccountG, '0'),
				testCase.watchedMuxId,
			).accountId()
		: testCase.watchedAccountG;
	const record = structuredClone(testCase.record);
	// Inside the catch-up window of the first poll.
	record.created_at = new Date(Date.now() - 20_000).toISOString();
	record.transaction.created_at = record.created_at;
	const http = scriptedHorizon({
		passphrase: TESTNET,
		payments: { _embedded: { records: [record] } },
	});
	const staticData: Record<string, unknown> = {};
	const ctx = {
		getCredentials: async () => ({
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET,
		}),
		getNodeParameter: (name: string) => {
			if (name === 'accountId') return watched;
			throw new Error(`unexpected param ${name}`);
		},
		getWorkflowStaticData: () => staticData,
		getMode: () => 'trigger',
		declareBoundedPoll: () => undefined,
		helpers: { httpRequest: http },
		getNode: () => ({ name: 'Stellar Trigger', type: 'stellarInboundTrigger' }),
	};
	const out = await new StellarInboundTrigger().poll.call(ctx as never);
	const items = (out?.[0] ?? []).map((item) => item.json as Record<string, unknown>);
	return { items, record };
}

/** Changes to the watched account (same G address; for muxed, the same muxed id too). */
function ownChanges(testCase: Case, record: Row): BalanceChange[] {
	return record.asset_balance_changes.filter(
		(change) =>
			change.to === testCase.watchedAccountG &&
			(testCase.watchedMuxId == null ||
				String(change.destination_muxed_id ?? change.to_muxed_id ?? '') === testCase.watchedMuxId),
	);
}

describe('Trigger: contract row with several balance changes', () => {
	for (const testCase of fixtureJson.cases as Case[]) {
		it(`emits the watched account's own change when it is listed first (${testCase.name})`, async () => {
			const { items, record } = await pollOnce(testCase);
			const own = ownChanges(testCase, record);
			expect(own.length, 'fixture has a change to the watched account').toBeGreaterThan(0);
			expect(items.length).toBeGreaterThan(0);
			expect(String(items[0]!.amount)).toBe(String(own[0]!.amount));
			expect(String(items[0]!.to)).toBe(testCase.watchedAccountG);
		});
	}
});

describe('Trigger: contract row where the watched account\'s change is not listed first', () => {
	for (const testCase of laterJson.cases as Case[]) {
		it(`emits only what the watched account received (${testCase.name})`, async () => {
			const { items, record } = await pollOnce(testCase);
			const own = ownChanges(testCase, record);
			expect(own.length, 'fixture has a change to the watched account').toBeGreaterThan(0);
			expect(items).toHaveLength(own.length);
			items.forEach((item, index) => {
				const change = own[index]!;
				expect(String(item.amount)).toBe(change.amount);
				expect(String(item.asset_type)).toBe(String(change.asset_type));
				expect(item.asset_code ?? null).toBe(change.asset_code ?? null);
				expect(String(item.to)).toBe(testCase.watchedAccountG);
				if (testCase.watchedMuxId != null) {
					expect(String(item.to_muxed_id)).toBe(testCase.watchedMuxId);
				}
			});
		});
	}
});
