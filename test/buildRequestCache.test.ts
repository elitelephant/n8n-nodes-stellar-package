/**
 * Build reads Horizon once per run for what does not change between items:
 * the network check, the suggested fee and each destination account. A Build
 * of 100 items to one destination needs 4 requests (network, source,
 * destination, fee), not one network check, one destination read and one fee
 * read per item.
 *
 * Counting fake Horizon over the n8n httpRequest signature; no network.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { buildPayment, createBuildRequestCache } from '../transport/buildPayment';
import { HorizonTransport } from '../transport/horizonTransport';

const PASSPHRASE = sdk.Networks.TESTNET;
const HORIZON = 'https://horizon-testnet.stellar.org';

type AccountSpec = { sequence?: string; memoRequired?: boolean; trustlines?: string[] };

function countingHorizon(opts: {
	accounts: Record<string, AccountSpec>;
	/** Account ids that answer 404 this many times before they exist. */
	missingFirst?: Record<string, number>;
}) {
	const paths: string[] = [];
	const missing = { ...(opts.missingFirst ?? {}) };
	const fn = async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const path = new URL(url).pathname.replace(/^\/+/, '');
		paths.push(path === '' ? '/' : path);
		if (path === '') return { network_passphrase: PASSPHRASE };
		if (path === 'fee_stats') return { last_ledger_base_fee: 100, fee_charged: { p50: 100 } };
		const m = /^accounts\/([^/]+)$/.exec(path);
		if (m) {
			const id = decodeURIComponent(m[1]!);
			const spec = opts.accounts[id];
			if ((missing[id] ?? 0) > 0) missing[id]!--;
			else if (spec) {
				const data: Record<string, string> = spec.memoRequired ? { 'config.memo_required': 'MQ==' } : {};
				return {
					id,
					account_id: id,
					sequence: spec.sequence ?? '100',
					balances: [
						{ asset_type: 'native', balance: '1000' },
						...(spec.trustlines ?? []).map((line) => {
							const [code, issuer] = line.split(':');
							return { asset_type: 'credit_alphanum4', asset_code: code, asset_issuer: issuer, balance: '0' };
						}),
					],
					data,
					data_attr: { ...data },
				};
			}
			const err = new Error('Not Found') as Error & { statusCode?: number; response?: unknown };
			err.statusCode = 404;
			err.response = { statusCode: 404, body: { status: 404, title: 'Resource Missing' } };
			throw err;
		}
		throw new Error(`countingHorizon: unexpected ${url}`);
	};
	const count = (prefix: string) => paths.filter((p) => p === prefix || p.startsWith(prefix)).length;
	return Object.assign(fn, { paths, count });
}

type BuildItem = {
	destination: string;
	amount?: string;
	assetCode?: string;
	assetIssuer?: string;
	memo?: string;
};

async function runBuild(
	http: ReturnType<typeof countingHorizon>,
	source: string,
	items: BuildItem[],
	continueOnFail = false,
) {
	const ctx = {
		getInputData: () => items.map((_, i) => ({ json: { i } })),
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			const item = items[i]!;
			const values: Record<string, unknown> = {
				operation: 'buildPayment',
				sourceAccount: source,
				destination: item.destination,
				amount: item.amount ?? '1',
				assetCode: item.assetCode ?? 'XLM',
				assetIssuer: item.assetIssuer ?? '',
				memo: item.memo ?? '',
				timeLimit: 3600,
				fee: '',
			};
			if (name in values) return values[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected param ${name}`);
		},
		getCredentials: async () => ({ horizonUrl: HORIZON, networkPassphrase: PASSPHRASE }),
		getNode: () => ({ name: 'Stellar', typeVersion: 2 }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: http },
	};
	const out = await new StellarV1().execute.call(ctx as never);
	return out[0]!.map((item) => item.json as Record<string, unknown>);
}

const key = () => sdk.Keypair.random().publicKey();

describe('Build reads Horizon once per run for the network, the fee and each destination', () => {
	it('100 items to one destination take 4 requests: network, source, destination, fee', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: { sequence: '100' }, [dest]: {} } });
		const out = await runBuild(http, source, Array.from({ length: 100 }, () => ({ destination: dest })));
		expect(out).toHaveLength(100);
		expect(out.every((row) => typeof row.transactionXdr === 'string')).toBe(true);
		expect(
			{ total: http.paths.length, root: http.count('/'), dest: http.count(`accounts/${dest}`), fee: http.count('fee_stats') },
			http.paths.slice(0, 12).join(' '),
		).toEqual({ total: 4, root: 1, dest: 1, fee: 1 });
	});

	it('items to 3 destinations take 6 requests', async () => {
		const source = key();
		const dests = [key(), key(), key()];
		const accounts: Record<string, AccountSpec> = { [source]: {} };
		for (const d of dests) accounts[d] = {};
		const http = countingHorizon({ accounts });
		const items = Array.from({ length: 9 }, (_, i) => ({ destination: dests[i % 3]! }));
		const out = await runBuild(http, source, items);
		expect(out).toHaveLength(9);
		expect(http.paths.length).toBe(6);
	});

	it('keeps sequence numbers 101, 102, 103 for one source', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: { sequence: '100' }, [dest]: {} } });
		const out = await runBuild(http, source, [{ destination: dest }, { destination: dest }, { destination: dest }]);
		expect(out.map((row) => row.sequence)).toEqual(['101', '102', '103']);
	});

	it('does not keep a missing destination: the next item to it asks again and builds', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: {}, [dest]: {} }, missingFirst: { [dest]: 1 } });
		const out = await runBuild(http, source, [{ destination: dest }, { destination: dest }], true);
		expect(out[0]!.error).toBeDefined();
		expect(String(out[0]!.error)).toMatch(/Destination account does not exist/);
		expect(typeof out[1]!.transactionXdr).toBe('string');
		expect(http.count(`accounts/${dest}`)).toBe(2);
	});

	it('checks memo_required on every item from one destination read', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: {}, [dest]: { memoRequired: true } } });
		const out = await runBuild(
			http,
			source,
			[{ destination: dest, memo: 'order-1' }, { destination: dest }, { destination: dest, memo: 'order-3' }],
			true,
		);
		expect(typeof out[0]!.transactionXdr).toBe('string');
		expect(String(out[1]!.error)).toMatch(/requires a memo/);
		expect(typeof out[2]!.transactionXdr).toBe('string');
		expect(http.count(`accounts/${dest}`)).toBe(1);
	});

	it('checks the trustline per item, so different assets to one destination get their own answer', async () => {
		const source = key();
		const dest = key();
		const issuer = key();
		const http = countingHorizon({ accounts: { [source]: {}, [dest]: { trustlines: [`USD:${issuer}`] } } });
		const out = await runBuild(
			http,
			source,
			[
				{ destination: dest, assetCode: 'USD', assetIssuer: issuer },
				{ destination: dest, assetCode: 'EUR', assetIssuer: issuer },
				{ destination: dest },
			],
			true,
		);
		expect(out[0]!.asset).toBe(`USD:${issuer}`);
		expect(String(out[1]!.error)).toMatch(/no trustline for EUR/);
		expect(out[2]!.asset).toBe('XLM');
		expect(http.count(`accounts/${dest}`)).toBe(1);
	});
});

describe('buildPayment called on its own', () => {
	const params = (source: string, dest: string) => ({
		sourceAccount: source,
		destination: dest,
		amount: '1',
		assetCode: 'XLM',
		networkPassphrase: PASSPHRASE,
	});

	it('checks the network itself when no run-level check is recorded', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: {}, [dest]: {} } });
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: HORIZON });
		await buildPayment(transport, params(source, dest), new Map(), createBuildRequestCache());
		expect(http.count('/')).toBe(1);
	});

	it('skips its own network check when the run already checked the same passphrase', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: {}, [dest]: {} } });
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: HORIZON });
		const cache = createBuildRequestCache();
		cache.networkCheckedFor = PASSPHRASE;
		await buildPayment(transport, params(source, dest), new Map(), cache);
		expect(http.count('/')).toBe(0);
	});

	it('still accepts a plain Map as its third argument and keeps the source sequence', async () => {
		const source = key();
		const dest = key();
		const http = countingHorizon({ accounts: { [source]: { sequence: '7' }, [dest]: {} } });
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: HORIZON });
		const sources = new Map();
		const a = await buildPayment(transport, params(source, dest), sources);
		const b = await buildPayment(transport, params(source, dest), sources);
		expect([a.sequence, b.sequence]).toEqual(['8', '9']);
		expect(http.count(`accounts/${source}`)).toBe(1);
	});
});
