/**
 * Hunt residuals: Check Paid v1 compat (34), paging/memo (35), humanized reads (22),
 * submit timeout (50), SAC muxed Check Paid (49), pack scrub surface (54).
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import * as sdk from '@stellar/stellar-sdk';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	HorizonTransport,
	extractHttpStatus,
	matchInvokeHostTransfer,
	resolveAccountRef,
} = require(join(root, 'dist/transport/index.js')) as typeof import('../transport');

const recvKp = sdk.Keypair.random();
const sendKp = sdk.Keypair.random();
const G_R = recvKp.publicKey();
const G_S = sendKp.publicKey();
const PASSPHRASE = 'Test SDF Network ; September 2015';

function makeHttpMock(
	handler: (opts: {
		url?: string;
		method?: string;
		qs?: Record<string, unknown>;
		timeout?: number;
		body?: unknown;
	}) => Promise<unknown> | unknown,
) {
	return vi.fn(async (opts: Record<string, unknown>) => handler(opts as never));
}

describe('34 Check Paid v1 displayOptions (0.0.2 upgrade)', () => {
	it('v1 Check Paid amount field does not require Resource Payment', () => {
		const { Stellar } = require(join(root, 'dist/nodes/Stellar/Stellar.node.js')) as {
			Stellar: new () => { description: { properties: Array<Record<string, unknown>> } };
		};
		const props = new Stellar().description.properties;
		const amount = props.find((p) => p.name === 'amount') as {
			displayOptions?: { show?: Record<string, unknown>; hide?: Record<string, unknown> };
		};
		expect(amount?.displayOptions?.show?.operation).toEqual(
			expect.arrayContaining(['checkPaid']),
		);
		expect(amount?.displayOptions?.show?.resource).toBeUndefined();
		const resource = props.find((p) => p.name === 'resource') as {
			displayOptions?: { show?: Record<string, unknown> };
		};
		expect(resource?.displayOptions?.show?.['@version']).toEqual([2]);
		const v1Op = props.find((p) => {
			const show = (p.displayOptions as { show?: Record<string, unknown> } | undefined)?.show;
			return p.name === 'operation' && Array.isArray(show?.['@version']) && show?.['@version'].includes(1);
		}) as { options?: Array<{ value: string }> };
		expect(v1Op?.options?.map((o) => o.value)).toEqual(
			expect.arrayContaining(['checkPaid', 'getAccount', 'getTransaction']),
		);
	});
});

describe('22 humanize Get Account / Get Transaction', () => {
	it('extractHttpStatus parses status from message when fields missing', () => {
		expect(
			extractHttpStatus(Object.assign(new Error('Request failed with status code 404'), {})),
		).toBe(404);
	});

	it('getAccount 404 names the account/network fix', async () => {
		const httpRequest = makeHttpMock(async () => {
			throw Object.assign(new Error('Request failed with status code 404'), {
				response: {
					status: 404,
					data: { detail: 'The resource at the url /accounts/G… was not found.' },
				},
			});
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(transport.getAccount(G_R)).rejects.toMatchObject({
			kind: 'not_found',
			statusCode: 404,
			message: expect.stringMatching(/account does not exist|fund the account/i),
		});
	});

	it('getTransaction 404 names hash/network', async () => {
		const httpRequest = makeHttpMock(async () => {
			throw Object.assign(new Error('Request failed with status code 404'), {
				statusCode: 404,
				response: { status: 404, data: { detail: 'Not Found' } },
			});
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(transport.getTransaction('ab'.repeat(32))).rejects.toMatchObject({
			kind: 'not_found',
			message: expect.stringMatching(/No transaction with this hash/i),
		});
	});
});

describe('50 submit timeout defaults like reads', () => {
	it('submitTransactionXdr passes ~30s timeout when unset', async () => {
		const httpRequest = makeHttpMock(async (opts) => {
			expect(opts.timeout).toBe(30_000);
			return { statusCode: 200, body: { successful: true, hash: 'ab'.repeat(32) } };
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await transport.submitTransactionXdr('AAAA');
		expect(httpRequest).toHaveBeenCalled();
	});
});

describe('49 Check Paid SAC to M via destination_muxed_id', () => {
	it('checkPaid paid:true for muxed customer when Horizon exposes destination_muxed_id', async () => {
		const mux = new sdk.MuxedAccount(new sdk.Account(G_R, '0'), '42');
		const mAddress = mux.accountId();
		const httpRequest = makeHttpMock(async (opts) => {
			const url = String(opts.url ?? '');
			if (url.includes('/payments')) {
				return {
					_embedded: {
						records: [
							{
								id: 'sac-op-1',
								type: 'invoke_host_function',
								transaction_successful: true,
								paging_token: '100',
								created_at: '2026-06-01T12:00:00Z',
								transaction_hash: 'cd'.repeat(32),
								asset_balance_changes: [
									{
										type: 'transfer',
										from: G_S,
										to: G_R,
										amount: '3.4000000',
										asset_type: 'native',
										destination_muxed_id: '42',
									},
								],
								transaction: { memo_type: 'text', memo: 'ORD' },
							},
						],
					},
				};
			}
			throw new Error(`unexpected ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const hit = await transport.checkPaid({
			accountId: mAddress,
			amount: '3.4',
			assetCode: 'XLM',
			memo: 'ORD',
			memoType: 'text',
		});
		expect(hit.paid).toBe(true);
		expect(
			matchInvokeHostTransfer(
				{
					type: 'invoke_host_function',
					asset_balance_changes: [
						{
							type: 'transfer',
							from: G_S,
							to: G_R,
							amount: '3.4000000',
							asset_type: 'native',
							destination_muxed_id: '42',
						},
					],
				},
				resolveAccountRef(mAddress),
				34000000n,
				true,
				'XLM',
				'',
			),
		).toBe(true);
	});
});

describe('35 deliberate-break coverage', () => {
	it('Check Paid follows cursor to the next page', async () => {
		const HASH = 'ee'.repeat(32);
		let pages = 0;
		const httpRequest = makeHttpMock(async (opts) => {
			const qs = (opts.qs ?? {}) as Record<string, unknown>;
			const cursor = qs.cursor != null ? String(qs.cursor) : '';
			pages += 1;
			if (!cursor) {
				return {
					_embedded: {
						records: [
							{
								id: 'old-1',
								type: 'payment',
								from: G_S,
								to: G_R,
								amount: '1.0000000',
								asset_type: 'native',
								transaction_successful: true,
								paging_token: '200',
								created_at: '2026-06-01T12:00:02Z',
								transaction_hash: 'ff'.repeat(32),
								transaction: { memo: 'OTHER', memo_type: 'text' },
							},
						],
					},
				};
			}
			return {
				_embedded: {
					records: [
						{
							id: 'hit-1',
							type: 'payment',
							from: G_S,
							to: G_R,
							amount: '1.0000000',
							asset_type: 'native',
							transaction_successful: true,
							paging_token: '100',
							created_at: '2026-06-01T12:00:01Z',
							transaction_hash: HASH,
							transaction: { memo: 'WANT', memo_type: 'text' },
						},
					],
				},
			};
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const hit = await transport.checkPaid({
			accountId: G_R,
			amount: '1',
			assetCode: 'XLM',
			memo: 'WANT',
			memoType: 'text',
			limit: 1,
			maxPages: 5,
		});
		expect(hit.paid).toBe(true);
		expect(hit.match?.id).toBe('hit-1');
		expect(pages).toBeGreaterThanOrEqual(2);
	});

	it('text memo mismatch does not count as paid', async () => {
		const httpRequest = makeHttpMock(async () => ({
			_embedded: {
				records: [
					{
						id: 'm1',
						type: 'payment',
						from: G_S,
						to: G_R,
						amount: '2.0000000',
						asset_type: 'native',
						transaction_successful: true,
						paging_token: '1',
						created_at: '2026-06-01T12:00:00Z',
						transaction_hash: '11'.repeat(32),
						transaction: { memo: 'RIGHT', memo_type: 'text' },
					},
				],
			},
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const miss = await transport.checkPaid({
			accountId: G_R,
			amount: '2',
			assetCode: 'XLM',
			memo: 'WRONG',
			memoType: 'text',
		});
		expect(miss.paid).toBe(false);
	});

	it('Stellar execute sets pairedItem to the item index (not always 0)', async () => {
		const { Stellar } = require(join(root, 'dist/nodes/Stellar/Stellar.node.js')) as {
			Stellar: new () => {
				execute: (this: unknown) => Promise<unknown[][]>;
			};
		};
		const node = new Stellar();
		const ctx = {
			getInputData: () => [{ json: { n: 0 } }, { json: { n: 1 } }],
			getCredentials: async () => ({
				horizonUrl: 'https://horizon-testnet.stellar.org',
				networkPassphrase: PASSPHRASE,
			}),
			helpers: {
				httpRequest: async (opts: { url?: string }) => {
					const url = String(opts.url ?? '');
					if (url.endsWith('/') || /stellar\.org\/?$/.test(url)) {
						return { network_passphrase: PASSPHRASE };
					}
					if (url.includes('/fee_stats')) return { last_ledger_base_fee: 100 };
					throw new Error(`unexpected ${url}`);
				},
			},
			getNodeParameter: (name: string, _itemIndex: number, fallback?: unknown) => {
				if (name === 'operation') return 'getFeeStats';
				return fallback;
			},
			continueOnFail: () => false,
			getNode: () => ({ name: 'Stellar', type: 'stellar' }),
		};
		const out = (await node.execute.call(ctx as never)) as Array<
			Array<{ pairedItem?: { item: number } }>
		>;
		expect(out[0]?.map((r) => r.pairedItem?.item)).toEqual([0, 1]);
	});
});

describe('42 Trigger search description is product-facing', () => {
	it('Trigger description has no httpRequest/transport lab wording', () => {
		const { StellarTrigger } = require(
			join(root, 'dist/nodes/StellarTrigger/StellarTrigger.node.js'),
		) as { StellarTrigger: new () => { description: { description: string } } };
		const d = new StellarTrigger().description.description;
		expect(d.toLowerCase()).not.toMatch(/httprequest|transport/);
		expect(d.toLowerCase()).toMatch(/inbound|payment|watch|poll/);
	});
});

describe('54 pack scrub surface', () => {
	it('COMPLIANCE does not name lab owners', () => {
		const text = readFileSync(join(root, 'COMPLIANCE.md'), 'utf8');
		expect(text).not.toMatch(/Santiago/i);
		expect(text).not.toMatch(/instaward/i);
		expect(text).toMatch(/SOW/);
	});
});

describe('35 Allowed Assets + secret leak guards', () => {
	it('checkPolicy refuses native payment when Allowed Assets is only a credit', () => {
		const {
			checkPolicy,
			policyTransactionFromDecoded,
		} = require(join(root, 'dist/nodes/StellarSigner/checkPolicy.js')) as {
			checkPolicy: (
				policy: unknown,
				tx: unknown,
				opts?: { nowSeconds?: number },
			) => { message?: string } | null;
			policyTransactionFromDecoded: (decoded: unknown) => unknown;
		};
		const { parsePolicyFields } = require(join(root, 'dist/nodes/StellarSigner/policyParse.js')) as {
			parsePolicyFields: (c: Record<string, unknown>) => { ok: boolean; policy?: unknown };
		};
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const issuer = sdk.Keypair.random().publicKey();
		const account = new sdk.Account(source.publicKey(), '1');
		const now = Math.floor(Date.now() / 1000);
		const xdr = new sdk.TransactionBuilder(account, {
			fee: '100',
			networkPassphrase: PASSPHRASE,
			timebounds: { minTime: 0, maxTime: now + 600 },
		})
			.addOperation(
				sdk.Operation.payment({
					destination: dest,
					asset: sdk.Asset.native(),
					amount: '1',
				}),
			)
			.build()
			.toXDR();
		const tx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE) as never,
		);
		const parsed = parsePolicyFields({
			maxAmounts: 'XLM=10',
			allowedDestinations: dest,
			maxFee: 1000,
			allowedAssets: `USDC:${issuer}`,
			allowedOperations: 'payment',
		});
		expect(parsed.ok).toBe(true);
		const violation = checkPolicy(parsed.policy, tx, { nowSeconds: now });
		expect(violation?.message).toMatch(/Allowed Assets|not allowed|asset/i);
	});

	it('assertNoSecretLeak remains wired on Signer continueOnFail paths', () => {
		const signerPath = join(root, 'dist/nodes/StellarSigner/StellarSigner.node.js');
		const src = readFileSync(signerPath, 'utf8');
		expect((src.match(/assertNoSecretLeak\(/g) ?? []).length).toBeGreaterThanOrEqual(8);
		const refuse = readFileSync(
			join(root, 'test/fixtures/signer-refuse-execution.json'),
			'utf8',
		);
		expect(refuse.toLowerCase()).not.toMatch(/\"secretkey\"\s*:/);
	});
});
