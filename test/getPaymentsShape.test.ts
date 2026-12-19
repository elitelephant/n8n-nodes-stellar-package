/**
 * Get Payments output shape for workflows saved with typeVersion 1 and for
 * typeVersion 2. Every version returns one flat item per payment, with no
 * `_embedded` wrapper and no `_links`, so the node after Get Payments runs once
 * per payment whatever version the workflow was saved with.
 *
 * Limit of the fake: typeVersion is set directly on getNode(); n8n sets it from
 * the saved workflow. Migration of saved workflows is covered by its own tests.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';

async function runGetPayments(typeVersion: number) {
	const account = sdk.Keypair.random().publicKey();
	const other = sdk.Keypair.random().publicKey();
	const record = (n: number) => ({
		id: `100${n}`,
		paging_token: `100${n}`,
		type: 'payment',
		type_i: 1,
		created_at: '2026-12-15T16:00:00Z',
		transaction_successful: true,
		transaction_hash: 'ab'.repeat(32),
		source_account: other,
		from: other,
		to: account,
		asset_type: 'native',
		amount: `${n}.0000000`,
		transaction: { memo: 'm', memo_type: 'text' },
	});
	const body = {
		_links: { self: { href: 'https://horizon-testnet.stellar.org/accounts/x/payments' } },
		_embedded: { records: [record(1), record(2), record(3)] },
	};
	const http = scriptedHorizon({ passphrase: TESTNET, accounts: [account], payments: body });
	const params: Record<string, unknown> = { operation: 'getPayments', accountId: account };
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _itemIndex: number, fallback?: unknown) => {
			if (name in params) return params[name];
			// A saved version 1 node has no value for newer parameters: n8n returns the default.
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected param ${name}`);
		},
		getCredentials: async () => ({
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET,
		}),
		getNode: () => ({ name: 'Stellar', typeVersion }),
		continueOnFail: () => false,
		helpers: { httpRequest: http },
	};
	const out = await new StellarV1().execute.call(ctx as never);
	return out[0]!.map((item) => item.json as Record<string, unknown>);
}

describe('Get Payments output shape', () => {
	it('returns one flat item per payment for saved version 1 and for version 2, with no _embedded or _links', async () => {
		for (const typeVersion of [1, 2]) {
			const items = await runGetPayments(typeVersion);
			expect(
				items.length,
				`typeVersion ${typeVersion} returned ${items.length} items, expected 3 (one per payment)`,
			).toBe(3);
			for (const [index, item] of items.entries()) {
				expect(item._embedded, `typeVersion ${typeVersion} item ${index} carries _embedded`).toBeUndefined();
				expect(item._links, `typeVersion ${typeVersion} item ${index} carries _links`).toBeUndefined();
			}
			expect(items.every((item) => String(item.amount ?? '').length > 0)).toBe(true);
		}
	});

	it('keeps typeVersion 2 returning one flat item per payment', async () => {
		const items = await runGetPayments(2);
		expect(items.length).toBe(3);
		expect(items[0]!._embedded).toBeUndefined();
	});
});
