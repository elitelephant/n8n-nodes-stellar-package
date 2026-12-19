/**
 * Stellar node with Continue On Fail: a failure inside the per-item loop (here
 * an invalid Account ID) comes back as one error item per input item, shaped
 * for n8n's error output (json keys only `error`, `message`, `details`).
 */
import { describe, expect, it } from 'vitest';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';

const ERROR_ITEM_KEYS = ['error', 'message', 'details'];

describe('Continue On Fail error items', () => {
	it('returns one error item per input item when a per-item parameter is invalid', async () => {
		const inputItems = 2;
		const params: Record<string, unknown> = {
			operation: 'getAccount',
			accountId: 'not-an-account',
			simplify: true,
		};
		const ctx = {
			getInputData: () => Array.from({ length: inputItems }, () => ({ json: {} })),
			getNodeParameter: (name: string, _itemIndex: number, fallback?: unknown) => {
				if (name in params) return params[name];
				if (fallback !== undefined) return fallback;
				throw new Error(`unexpected param ${name}`);
			},
			getCredentials: async () => ({
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: TESTNET,
			}),
			getNode: () => ({ name: 'Stellar', typeVersion: 2 }),
			continueOnFail: () => true,
			helpers: { httpRequest: scriptedHorizon({ passphrase: TESTNET }) },
		};

		const out = await new StellarV1().execute.call(ctx as never);

		const items = out[0] ?? [];
		expect(items.length).toBe(inputItems);
		for (const item of items) {
			const extra = Object.keys(item.json).filter((key) => !ERROR_ITEM_KEYS.includes(key));
			expect(extra, `item has non-error keys ${extra.join(',')}`).toEqual([]);
			const json = item.json as { error?: unknown; message?: unknown };
			expect(typeof json.error === 'string' || typeof json.message === 'string').toBe(true);
		}
	});
});
