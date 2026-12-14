import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const { StellarTrigger } = require(
	join(root, 'dist/nodes/StellarTrigger/StellarTrigger.node.js'),
) as typeof import('../nodes/StellarTrigger/StellarTrigger.node');
const { normalizeHorizonUrl } = require(
	join(root, 'dist/transport/index.js'),
) as typeof import('../transport');
const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const G_TEST = sdk.Keypair.random().publicKey();
const G_OTHER = sdk.Keypair.random().publicKey();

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

	it('manual Fetch Test Event with a different Account ID does not wipe production cursor', async () => {
		const httpRequest = vi.fn(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'sample-other',
						type: 'payment',
						to: G_OTHER,
						amount: '2',
					},
				],
			},
		}));
		const trigger = new StellarTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = 'Test SDF Network ; September 2015';
		const prodScope = `${G_TEST}\n${normalizeHorizonUrl(horizonUrl)}\n${networkPassphrase}`;
		const staticData: Record<string, unknown> = {
			paymentCursor: 'prod-cursor',
			paymentCursorScope: prodScope,
			paymentAccountId: G_TEST,
		};
		const ctx = makePollCtx({
			mode: 'manual',
			accountId: G_OTHER,
			horizonUrl,
			networkPassphrase,
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(out?.[0]?.[0]?.json?.paging_token).toBe('sample-other');
		expect(staticData.paymentCursor).toBe('prod-cursor');
		expect(staticData.paymentCursorScope).toBe(prodScope);
		expect(staticData.paymentAccountId).toBe(G_TEST);
	});

	it('scheduled poll scopes cursor with normalizeHorizonUrl (http and trailing slash)', async () => {
		const httpRequest = vi.fn(async () => ({
			_embedded: { records: [] },
		}));
		const trigger = new StellarTrigger();
		const networkPassphrase = 'Test SDF Network ; September 2015';
		const normalized = normalizeHorizonUrl('http://horizon-testnet.stellar.org/');
		const staticData: Record<string, unknown> = {
			paymentCursor: 'prod-cursor',
			paymentCursorScope: `${G_TEST}\n${normalized}\n${networkPassphrase}`,
		};
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl: 'http://horizon-testnet.stellar.org/',
			networkPassphrase,
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(out).toBeNull();
		// Same normalized scope ⇒ production cursor kept (not re-bootstrapped).
		expect(staticData.paymentCursor).toBe('prod-cursor');
		expect(staticData.paymentCursorScope).toBe(
			`${G_TEST}\n${normalized}\n${networkPassphrase}`,
		);
		expect(normalized).toBe('https://horizon-testnet.stellar.org');
	});

	it('migrates 0.0.4 staticData without paymentCursorScope when account matches', async () => {
		const waiting = {
			paging_token: 'waiting-2',
			type: 'payment',
			to: G_TEST,
			from: G_OTHER,
			amount: '3',
			created_at: new Date().toISOString(),
		};
		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const qs = (opts.qs ?? {}) as Record<string, unknown>;
			if (qs.cursor === 'legacy-004') {
				return {
					_embedded: {
						records: [
							{
								paging_token: 'waiting-1',
								type: 'payment',
								to: G_TEST,
								from: G_OTHER,
								amount: '1',
								created_at: new Date().toISOString(),
							},
							waiting,
						],
					},
				};
			}
			return { _embedded: { records: [] } };
		});
		const trigger = new StellarTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = 'Test SDF Network ; September 2015';
		// 0.0.4 shape: cursor present, scope missing.
		const staticData: Record<string, unknown> = {
			paymentCursor: 'legacy-004',
			paymentAccountId: G_TEST,
		};
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl,
			networkPassphrase,
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(staticData.paymentCursorScope).toBe(
			`${G_TEST}\n${horizonUrl}\n${networkPassphrase}`,
		);
		// Cursor preserved through migration — waiting set emitted, no re-bootstrap replay.
		expect(out?.[0]?.map((i) => i.json.paging_token)).toEqual(['waiting-1', 'waiting-2']);
		expect(staticData.paymentCursor).toBe('waiting-2');
	});

	it('wipes cursor on 0.0.4 migration when paymentAccountId differs', async () => {
		const httpRequest = vi.fn(async () => ({
			_embedded: {
				records: [
					{
						paging_token: 'foreign-tip',
						type: 'payment',
						to: G_TEST,
						created_at: '2020-01-01T00:00:00Z',
					},
				],
			},
		}));
		const trigger = new StellarTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = 'Test SDF Network ; September 2015';
		const staticData: Record<string, unknown> = {
			paymentCursor: 'legacy-other-account',
			paymentAccountId: G_OTHER,
		};
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl,
			networkPassphrase,
			staticData,
			httpRequest: httpRequest as never,
		});
		const out = await trigger.poll.call(ctx as never);
		expect(out).toBeNull();
		expect(staticData.paymentCursor).toBe('foreign-tip');
		expect(staticData.paymentCursorScope).toContain(G_TEST);
		expect(staticData.paymentAccountId).toBe(G_TEST);
	});
});
