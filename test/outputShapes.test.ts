/**
 * Output shape of Get Payments and Get Account, for nodes saved with
 * typeVersion 1 and with typeVersion 2, with Simplify on (the default) and
 * off (what the migration of workflows saved with 0.0.4 sets). The field lists
 * are the contract: a change that adds, drops or renames a field fails here and
 * must be made on purpose, with its upgrade note.
 *
 * Get Payments: one item per payment for both versions. With Simplify off the
 * item is Horizon's payment row, enriched, `_links` included. Get Account:
 * one item; with Simplify off it is Horizon's account record, as 0.0.4 gave.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';

const ACCOUNT = sdk.Keypair.random().publicKey();
const SENDER = sdk.Keypair.random().publicKey();

/** A payment row as Horizon returns it with join=transactions (fields of a real Testnet row). */
function horizonPayment(n: number) {
	return {
		_links: {
			self: { href: `https://horizon-testnet.stellar.org/operations/${n}` },
			transaction: { href: `https://horizon-testnet.stellar.org/transactions/${'ab'.repeat(32)}` },
			effects: { href: `https://horizon-testnet.stellar.org/operations/${n}/effects` },
			succeeds: { href: `https://horizon-testnet.stellar.org/effects?order=desc&cursor=${n}` },
			precedes: { href: `https://horizon-testnet.stellar.org/effects?order=asc&cursor=${n}` },
		},
		id: String(n),
		paging_token: String(n),
		transaction_successful: true,
		source_account: SENDER,
		type: 'payment',
		type_i: 1,
		created_at: '2026-12-15T16:00:00Z',
		transaction_hash: 'ab'.repeat(32),
		transaction: { hash: 'ab'.repeat(32), memo: 'order-1', memo_type: 'text', successful: true },
		asset_type: 'native',
		from: SENDER,
		to: ACCOUNT,
		amount: '1.0000000',
	};
}

/** An account record as Horizon returns it (fields of a real Testnet account). */
const HORIZON_ACCOUNT = {
	_links: { self: { href: `https://horizon-testnet.stellar.org/accounts/${ACCOUNT}` } },
	id: ACCOUNT,
	account_id: ACCOUNT,
	sequence: '123',
	sequence_ledger: 100,
	sequence_time: '1765800000',
	subentry_count: 0,
	last_modified_ledger: 100,
	last_modified_time: '2026-12-15T16:00:00Z',
	thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
	flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
	balances: [{ balance: '100.0000000', asset_type: 'native' }],
	signers: [{ weight: 1, key: ACCOUNT, type: 'ed25519_public_key' }],
	data: {},
	num_sponsoring: 0,
	num_sponsored: 0,
	paging_token: ACCOUNT,
};

async function run(operation: string, typeVersion: number, simplify: boolean | undefined) {
	const base = scriptedHorizon({
		passphrase: TESTNET,
		accounts: [ACCOUNT],
		payments: { _links: { self: { href: 'x' } }, _embedded: { records: [horizonPayment(2), horizonPayment(1)] } },
	});
	const http = async (req: Record<string, unknown>) => {
		const path = new URL(String(req.url)).pathname;
		if (path === `/accounts/${ACCOUNT}`) return structuredClone(HORIZON_ACCOUNT);
		return await base(req);
	};
	const params: Record<string, unknown> = { operation, accountId: ACCOUNT };
	// A node saved without the field (every node saved with 0.0.4) reads the default.
	if (simplify !== undefined) params.simplify = simplify;
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (name in params) return params[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected param ${name}`);
		},
		getCredentials: async () => ({ horizonUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: TESTNET }),
		getNode: () => ({ name: 'Stellar', typeVersion }),
		continueOnFail: () => false,
		helpers: { httpRequest: http },
	};
	const out = await new StellarV1().execute.call(ctx as never);
	return out[0]!.map((item) => item.json as Record<string, unknown>);
}

const keys = (row: Record<string, unknown>) => Object.keys(row).sort();

const PAYMENT_SIMPLIFIED = [
	'amount',
	'asset_type',
	'created_at',
	'from',
	'id',
	'paging_token',
	'source_account',
	'to',
	'transaction_hash',
	'transaction_successful',
	'type',
];
const PAYMENT_FULL = [
	'_links',
	'amount',
	'asset_type',
	'created_at',
	'from',
	'id',
	'paging_token',
	'source_account',
	'to',
	'transaction',
	'transaction_hash',
	'transaction_successful',
	'type',
	'type_i',
];
const ACCOUNT_SIMPLIFIED = [
	'account_id',
	'balances',
	'data',
	'flags',
	'id',
	'sequence',
	'signers',
	'subentry_count',
	'thresholds',
];
const ACCOUNT_FULL = Object.keys(HORIZON_ACCOUNT).sort();

describe('Get Payments and Get Account output shape', () => {
	for (const typeVersion of [1, 2]) {
		it(`Get Payments, typeVersion ${typeVersion}, Simplify left at its default: one short item per payment`, async () => {
			const rows = await run('getPayments', typeVersion, undefined);
			expect(rows).toHaveLength(2);
			for (const row of rows) expect(keys(row)).toEqual(PAYMENT_SIMPLIFIED);
		});

		it(`Get Payments, typeVersion ${typeVersion}, Simplify off: one full payment row per item, _links kept`, async () => {
			const rows = await run('getPayments', typeVersion, false);
			expect(rows).toHaveLength(2);
			for (const row of rows) expect(keys(row)).toEqual(PAYMENT_FULL);
			expect(rows.map((r) => r.id)).toEqual(['2', '1']);
		});

		it(`Get Account, typeVersion ${typeVersion}, Simplify left at its default: the short field set`, async () => {
			const rows = await run('getAccount', typeVersion, undefined);
			expect(rows).toHaveLength(1);
			expect(keys(rows[0]!)).toEqual(ACCOUNT_SIMPLIFIED);
		});

		it(`Get Account, typeVersion ${typeVersion}, Simplify off: Horizon's account record, _links and last_modified fields kept`, async () => {
			const rows = await run('getAccount', typeVersion, false);
			expect(rows).toHaveLength(1);
			expect(keys(rows[0]!)).toEqual(ACCOUNT_FULL);
		});
	}
});
