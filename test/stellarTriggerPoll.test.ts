import { describe, expect, it, vi } from 'vitest';
import { StellarInboundTrigger } from '../nodes/StellarInboundTrigger/StellarInboundTrigger.node';
import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { HorizonTransport, normalizeHorizonUrl } from '../transport';
import * as sdk from '@stellar/stellar-sdk/base';

const G_TEST = sdk.Keypair.random().publicKey();
const G_OTHER = sdk.Keypair.random().publicKey();
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/** Wrap a payments mock so F11 network pin (GET /) succeeds. */
function withNetworkRoot(
	passphrase: string,
	handler: (opts: Record<string, unknown>) => Promise<unknown> | unknown,
) {
	return async (opts: Record<string, unknown>) => {
		const url = String(opts.url ?? '');
		try {
			const u = new URL(url);
			if (u.pathname === '/' || u.pathname === '') {
				return { network_passphrase: passphrase };
			}
		} catch {
			const path = url.replace(/^https?:\/\/[^/]+\/?/, '');
			if (path === '' || path === '/') {
				return { network_passphrase: passphrase };
			}
		}
		return handler(opts);
	};
}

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
		getNode: () => ({ name: 'Stellar Trigger', type: 'stellarInboundTrigger' }),
	};
}

describe('StellarInboundTrigger.poll', () => {
	it('keys cursor by account + Horizon + network and resets on change', async () => {
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async () => ({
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
			})),
		);
		const trigger = new StellarInboundTrigger();
		const staticData: Record<string, unknown> = {
			paymentCursor: 'old-foreign',
			paymentCursorScope: 'other',
		};
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET_PASSPHRASE,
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
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async () => ({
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
			})),
		);
		const trigger = new StellarInboundTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = TESTNET_PASSPHRASE;
		const staticData: Record<string, unknown> = {
			paymentCursor: 'prod-cursor',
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
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async () => ({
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
			})),
		);
		const trigger = new StellarInboundTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = TESTNET_PASSPHRASE;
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
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async () => ({
				_embedded: { records: [] },
			})),
		);
		const trigger = new StellarInboundTrigger();
		const networkPassphrase = TESTNET_PASSPHRASE;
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
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async (opts: Record<string, unknown>) => {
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
			}),
		);
		const trigger = new StellarInboundTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = TESTNET_PASSPHRASE;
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
		expect(out?.[0]?.map((i) => i.json.paging_token)).toEqual(['waiting-1', 'waiting-2']);
		expect(staticData.paymentCursor).toBe('waiting-2');
	});

	it('wipes cursor on 0.0.4 migration when paymentAccountId differs', async () => {
		const httpRequest = vi.fn(
			withNetworkRoot(TESTNET_PASSPHRASE, async () => ({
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
			})),
		);
		const trigger = new StellarInboundTrigger();
		const horizonUrl = 'https://horizon-testnet.stellar.org';
		const networkPassphrase = TESTNET_PASSPHRASE;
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

	it('refuses poll when Horizon network_passphrase mismatches credential (F11)', async () => {
		const httpRequest = vi.fn(
			withNetworkRoot('Public Global Stellar Network ; September 2015', async () => ({
				_embedded: { records: [] },
			})),
		);
		const trigger = new StellarInboundTrigger();
		const ctx = makePollCtx({
			mode: 'trigger',
			accountId: G_TEST,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET_PASSPHRASE,
			httpRequest: httpRequest as never,
		});
		await expect(trigger.poll.call(ctx as never)).rejects.toThrow(
			/network_passphrase does not match/i,
		);
	});

	it('Fetch Test Event never moves the saved cursor, even if the poll returns one', async () => {
		const spy = vi.spyOn(HorizonTransport.prototype, 'pollPayments').mockResolvedValue({
			records: [{ paging_token: '777', type: 'payment', to: G_TEST, amount: '1' }],
			nextCursor: '777',
		} as never);
		try {
			const httpRequest = vi.fn(withNetworkRoot(TESTNET_PASSPHRASE, async () => ({})));
			const ctx = makePollCtx({
				mode: 'manual',
				accountId: G_TEST,
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: TESTNET_PASSPHRASE,
				httpRequest: httpRequest as never,
			});
			const out = await new StellarInboundTrigger().poll.call(ctx as never);
			expect(out?.[0]).toHaveLength(1);
			const staticData = ctx.getWorkflowStaticData() as Record<string, unknown>;
			expect(staticData.paymentCursor).toBeUndefined();
		} finally {
			spy.mockRestore();
		}
	});

	it('node description stays distinct from Stellar read/build node (42)', () => {
		const trigger = new StellarInboundTrigger();
		const stellar = new StellarV1();
		expect(trigger.description.description).not.toBe(stellar.description.description);
		expect(trigger.description.description).toMatch(/[Pp]oll/);
		expect(stellar.description.description).toMatch(/[Bb]uild|Read|Check Paid/i);
		// n8n Node Creator pairs name X with XTrigger and overwrites X.description
		expect(trigger.description.name).toMatch(/Trigger$/);
		expect(trigger.description.name.replace('Trigger', '')).not.toBe(stellar.description.name);
	});
});
