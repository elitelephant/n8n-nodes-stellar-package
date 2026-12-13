import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { StellarTrigger } = require(
	join(root, 'dist/nodes/StellarTrigger/StellarTrigger.node.js'),
) as typeof import('../nodes/StellarTrigger/StellarTrigger.node');
const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const G_TEST = sdk.Keypair.random().publicKey();

function makePollCtx(opts: {
	mode: 'manual' | 'trigger';
	accountId: string;
	horizonUrl: string;
	networkPassphrase: string;
	staticData?: Record<string, unknown>;
	httpRequest: (opts: Record<string, unknown>) => Promise<unknown>;
}) {
	const staticData = opts.staticData ?? {};
	return {
		getCredentials: async () => ({
			horizonUrl: opts.horizonUrl,
			networkPassphrase: opts.networkPassphrase,
		}),
		getNodeParameter: (name: string) => {
			if (name === 'accountId') return opts.accountId;
			throw new Error(`unexpected param ${name}`);
		},
		getWorkflowStaticData: () => staticData,
		getMode: () => opts.mode,
		declareBoundedPoll: vi.fn(),
		helpers: {
			httpRequest: opts.httpRequest,
		},
		getNode: () => ({ name: 'Stellar Trigger', type: 'stellarTrigger' }),
	};
}

describe('StellarTrigger.poll', () => {
	it('keys cursor by account + Horizon + network and resets on change', async () => {
		const httpRequest = vi.fn(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'stale',
						type: 'payment',
						to: G_TEST,
						created_at: '2020-01-01T00:00:00Z',
					},
				],
			},
		}));
		const trigger = new StellarTrigger();
		const staticData: Record<string, unknown> = {
			paymentCursor: 'old-foreign',
			paymentCursorScope: 'other',
		};
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: 'Test SDF Network ; September 2015',
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(out).toBeNull();
		expect(staticData.paymentCursor).toBe('stale');
		expect(String(staticData.paymentCursorScope)).toContain(G_TEST);
		expect(String(staticData.paymentCursorScope)).toContain(
			'https://horizon-testnet.stellar.org',
		);
	});

	it('manual Fetch Test Event returns a sample and does not move production cursor', async () => {
		const httpRequest = vi.fn(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'sample-2',
						type: 'payment',
						to: G_TEST,
						amount: '1.5',
						memo: 't',
						memo_type: 'text',
					},
				],
			},
		}));
		const trigger = new StellarTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = 'Test SDF Network ; September 2015';
		const staticData: Record<string, unknown> = {
			paymentCursor: 'prod-cursor',
			// Same scope as production so Fetch Test Event does not reset the cursor key.
			paymentCursorScope: `${G_TEST}\n${horizonUrl}\n${networkPassphrase}`,
		};
		const ctx = makePollCtx({
			mode: 'manual',
			accountId: G_TEST,
			horizonUrl,
			networkPassphrase,
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(out?.[0]?.[0]?.json?.paging_token).toBe('sample-2');
		expect(staticData.paymentCursor).toBe('prod-cursor');
	});
});
