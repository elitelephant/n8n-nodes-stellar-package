/**
 * Items from a manual Trigger run (Fetch Test Event, or a manual workflow test)
 * carry `testEvent: true`, so a workflow can branch on it before any paying step:
 * the sample is a real past payment, and a chained refund would pay it again.
 * Items from scheduled polling do not carry the field.
 *
 * Fake Horizon payments page and a hand-made poll context; the item shape
 * snapshot of the Trigger is kept elsewhere, this checks only the marker.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarInboundTrigger } from '../nodes/StellarInboundTrigger/StellarInboundTrigger.node';

const ACCOUNT = sdk.Keypair.random().publicKey();
const FROM = sdk.Keypair.random().publicKey();
const PASSPHRASE = 'Test SDF Network ; September 2015';
const HORIZON = 'https://horizon-testnet.stellar.org';

function payment(token: string) {
	return {
		id: token,
		paging_token: token,
		type: 'payment',
		transaction_successful: true,
		created_at: new Date().toISOString(),
		from: FROM,
		to: ACCOUNT,
		asset_type: 'native',
		amount: '1.5000000',
		transaction_hash: 'ab'.repeat(32),
	};
}

function pollContext(mode: 'manual' | 'trigger') {
	const staticData: Record<string, unknown> = {
		paymentCursor: 'prod-cursor',
		paymentCursorScope: `${ACCOUNT}\n${HORIZON}\n${PASSPHRASE}`,
	};
	return {
		getCredentials: async () => ({ horizonUrl: HORIZON, networkPassphrase: PASSPHRASE }),
		getNodeParameter: (name: string) => {
			if (name === 'accountId') return ACCOUNT;
			throw new Error(`unexpected param ${name}`);
		},
		getWorkflowStaticData: () => staticData,
		getMode: () => mode,
		declareBoundedPoll: () => {},
		getNode: () => ({ name: 'Stellar Trigger', type: 'stellarInboundTrigger' }),
		helpers: {
			httpRequest: async (opts: Record<string, unknown>) => {
				const path = new URL(String(opts.url ?? '')).pathname;
				if (path === '/' || path === '') return { network_passphrase: PASSPHRASE };
				return { _embedded: { records: [payment('1001'), payment('1002')] } };
			},
		},
	};
}

describe('Stellar Trigger items from a manual run are marked', () => {
	it('a manual run marks every item with testEvent: true', async () => {
		const out = await new StellarInboundTrigger().poll.call(pollContext('manual') as never);
		const items = (out?.[0] ?? []).map((item) => item.json as Record<string, unknown>);
		expect(items.length).toBeGreaterThan(0);
		for (const item of items) expect(item.testEvent).toBe(true);
	});

	it('a scheduled poll returns items without the field', async () => {
		const out = await new StellarInboundTrigger().poll.call(pollContext('trigger') as never);
		const items = (out?.[0] ?? []).map((item) => item.json as Record<string, unknown>);
		expect(items.length).toBeGreaterThan(0);
		for (const item of items) expect('testEvent' in item).toBe(false);
	});
});
