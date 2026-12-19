/**
 * Node versions: Stellar typeVersion 1/2 and Stellar Signer typeVersion 1 keep the parameter
 * layout of 0.0.5 for saved workflows; Stellar typeVersion 3 and Signer typeVersion 2 keep
 * optional inputs in a collection. Saved parameters go through n8n's own resolution
 * (getNodeParameters, as n8n does when it loads a workflow) before the node runs, and the
 * old and new layouts must give the same requests and results. Fake Horizon; no network.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';
import type { INodeProperties, INodeType, INodeTypeDescription } from 'n8n-workflow';
import { getNodeParameters } from 'n8n-workflow';

import { Stellar } from '../nodes/Stellar/Stellar.node';
import { ADDITIONAL_FIELD_DEFAULTS } from '../nodes/Stellar/execute';
import { StellarSigner } from '../nodes/StellarSigner/StellarSigner.node';
import { uniquenessSaltMaxForTimeLimit } from '../transport/batchTiming';
import frozen from './fixtures/node-descriptions-0.0.5.json' with { type: 'json' };
import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { postCount, signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';
import { signedPayment } from './helpers/submitScenario';

const PASSPHRASE = sdk.Networks.TESTNET;
const HORIZON = 'https://horizon-testnet.stellar.org';
const BASE_KEYS = ['displayName', 'name', 'icon', 'group', 'subtitle', 'description', 'defaultVersion'];

const stellar = new Stellar();
const signer = new StellarSigner();

function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function versionOf(nodeType: Stellar | StellarSigner, version: number): INodeType {
	return nodeType.getNodeType(version);
}

/** Saved parameters as n8n resolves them for a node of this type and version. */
function resolve(
	nodeType: Stellar | StellarSigner,
	version: number,
	saved: Record<string, unknown>,
): Record<string, unknown> {
	const desc = versionOf(nodeType, version).description;
	const out = getNodeParameters(
		desc.properties,
		saved as never,
		true,
		false,
		{ typeVersion: version } as never,
		desc,
	);
	return plain(out ?? {}) as Record<string, unknown>;
}

/** n8n's getNodeParameter over resolved parameters: dotted paths, fallback, else an error. */
function parameterReader(params: Record<string, unknown>) {
	return (name: string, _i: number, fallback?: unknown): unknown => {
		let value: unknown = params;
		for (const part of name.split('.')) {
			value =
				value !== null && typeof value === 'object'
					? (value as Record<string, unknown>)[part]
					: undefined;
		}
		if (value !== undefined) return value;
		if (fallback !== undefined) return fallback;
		throw new Error(`Could not get parameter ${name}`);
	};
}

/**
 * The scanner rule's test for one property list: a top-level field must be required, a
 * collection, a selector or one of n8n's standard top-level controls.
 */
function topLevelOptionalFields(properties: INodeProperties[]): string[] {
	const selectors = new Set(['resource', 'operation', 'authentication']);
	const standard: Record<string, string> = { simplify: 'boolean', limit: 'number' };
	return properties
		.filter(
			(p) =>
				!selectors.has(p.name) &&
				p.type !== 'collection' &&
				p.type !== 'fixedCollection' &&
				p.type !== 'notice' &&
				standard[p.name] !== p.type &&
				p.required !== true,
		)
		.map((p) => p.name);
}

describe('versioned entries', () => {
	it('Stellar serves typeVersion 1, 2 and 3 and adds new nodes as 3', () => {
		expect(Object.keys(stellar.nodeVersions).map(Number)).toEqual([1, 2, 3]);
		expect(stellar.currentVersion).toBe(3);
		expect(versionOf(stellar, 3).description.version).toBe(3);
	});

	it('Stellar Signer serves typeVersion 1 and 2 and adds new nodes as 2', () => {
		expect(Object.keys(signer.nodeVersions).map(Number)).toEqual([1, 2]);
		expect(signer.currentVersion).toBe(2);
		expect(versionOf(signer, 2).description.version).toBe(2);
	});

	it('every version repeats the base fields of its versioned entry', () => {
		for (const [nodeType, versions] of [
			[stellar, [1, 2, 3]],
			[signer, [1, 2]],
		] as const) {
			for (const v of versions) {
				const desc = versionOf(nodeType, v).description as unknown as Record<string, unknown>;
				const base = nodeType.description as unknown as Record<string, unknown>;
				for (const key of BASE_KEYS) {
					expect(plain(desc[key]), `${base.name} v${v} ${key}`).toEqual(plain(base[key]));
				}
				expect(desc.usableAsTool, `${base.name} v${v} usableAsTool`).toBe(true);
			}
		}
	});
});

describe('typeVersion 1/2 layouts are the 0.0.5 layouts, unchanged', () => {
	// The fixture is the compiled 0.0.5 description (commit af723ab). Only defaultVersion
	// may differ: it belongs to the node, and new nodes now get the newest version.
	const without = (d: Record<string, unknown>) => {
		const rest = plain(d);
		delete rest.defaultVersion;
		return rest;
	};

	it('Stellar typeVersion 1 and 2 describe exactly what 0.0.5 described', () => {
		for (const v of [1, 2]) {
			expect(without(versionOf(stellar, v).description as never)).toEqual(
				without(frozen.stellar as never),
			);
		}
	});

	it('Stellar Signer typeVersion 1 describes exactly what 0.0.5 described', () => {
		expect(without(versionOf(signer, 1).description as never)).toEqual(
			without(frozen.signer as never),
		);
	});

	it('a Build saved with 0.0.5 keeps Memo, Fee, Time Limit and Asset Issuer when n8n loads it', () => {
		const saved = {
			resource: 'payment',
			operation: 'buildPayment',
			sourceAccount: 'GSRC',
			destination: 'GDST',
			amount: '1',
			assetCode: 'USDC',
			assetIssuer: 'GISSUER',
			memo: 'ORDER-1',
			timeLimit: 120,
			fee: '200',
		};
		expect(resolve(stellar, 2, saved)).toMatchObject(saved);
	});

	it('the same saved parameters would lose those values on typeVersion 3, which is why saved nodes keep 2', () => {
		const params = resolve(stellar, 3, {
			resource: 'payment',
			operation: 'buildPayment',
			memo: 'ORDER-1',
			fee: '200',
		});
		expect(params).not.toHaveProperty('memo');
		expect(params).not.toHaveProperty('fee');
	});

	it('a Signer saved with 0.0.5 keeps Submit to Horizon and Transaction Hash when n8n loads it', () => {
		expect(resolve(signer, 1, { operation: 'sign', transactionXdr: 'AAAA', submit: true })).toMatchObject({
			submit: true,
		});
		expect(
			resolve(signer, 1, { operation: 'submit', transactionXdr: 'AAAA', transactionHash: 'ab'.repeat(32) }),
		).toMatchObject({ transactionHash: 'ab'.repeat(32) });
	});
});

describe('typeVersion 3 (Stellar) and 2 (Signer) layouts', () => {
	it('every top-level field is required, a selector, a standard control or a collection', () => {
		expect(topLevelOptionalFields(versionOf(stellar, 3).description.properties)).toEqual([]);
		expect(topLevelOptionalFields(versionOf(signer, 2).description.properties)).toEqual([]);
	});

	it('the 0.0.5 layouts are the ones the scanner rule would report (kept only for saved workflows)', () => {
		expect(topLevelOptionalFields(versionOf(stellar, 2).description.properties).sort()).toEqual(
			[
				'assetCode',
				'assetIssuer',
				'fee',
				'matchAnyMemo',
				'memo',
				'memoType',
				'receivedAfter',
				'searchLimit',
				'searchMaxPages',
				'sinceCursor',
				'sinceTransactionHash',
				'timeLimit',
			],
		);
		expect(topLevelOptionalFields(versionOf(signer, 1).description.properties).sort()).toEqual([
			'submit',
			'transactionHash',
		]);
	});

	it('Asset Code is the only field that became required, with the same default', () => {
		const v3 = versionOf(stellar, 3).description.properties;
		const v2 = versionOf(stellar, 2).description.properties;
		const assetCode = v3.find((p) => p.name === 'assetCode')!;
		expect(assetCode.required).toBe(true);
		expect(assetCode.default).toBe(v2.find((p) => p.name === 'assetCode')!.default);
		const newlyRequired = v3
			.filter((p) => p.required === true)
			.map((p) => p.name)
			.filter((name) => !v2.some((p) => p.name === name && p.required === true));
		expect(newlyRequired).toEqual(['assetCode']);
	});

	it('each Additional Fields option has the default the same field has at the top level of typeVersion 2', () => {
		const v2 = versionOf(stellar, 2).description.properties;
		const collections = versionOf(stellar, 3).description.properties.filter(
			(p) => p.name === 'additionalFields',
		);
		expect(collections.map((c) => c.displayOptions?.show?.operation)).toEqual([
			['buildPayment'],
			['checkPaid'],
		]);
		const seen = new Set<string>();
		for (const collection of collections) {
			expect(collection.type).toBe('collection');
			expect(collection.default).toEqual({});
			for (const option of collection.options as INodeProperties[]) {
				seen.add(option.name);
				const flat = v2.find((p) => p.name === option.name)!;
				expect(flat, option.name).toBeTruthy();
				expect(option.default, option.name).toEqual(flat.default);
				expect(ADDITIONAL_FIELD_DEFAULTS[option.name], option.name).toEqual(flat.default);
				// The field shows for the same operations as before.
				expect(
					(flat.displayOptions?.show?.operation as string[]).includes(
						(collection.displayOptions?.show?.operation as string[])[0]!,
					),
					option.name,
				).toBe(true);
			}
		}
		expect([...seen].sort()).toEqual(Object.keys(ADDITIONAL_FIELD_DEFAULTS).sort());
	});

	it('Signer options: Submit to Horizon on Sign (off when not set), Transaction Hash on Submit', () => {
		const props = versionOf(signer, 2).description.properties.filter((p) => p.name === 'options');
		expect(
			props.map((p) => [
				p.displayOptions?.show?.operation,
				(p.options as INodeProperties[]).map((o) => [o.name, o.default]),
			]),
		).toEqual([
			[['sign'], [['submit', false]]],
			[['submit'], [['transactionHash', '']]],
		]);
	});

	it('Signer typeVersion 2 keeps the operations, actions and credentials of typeVersion 1', () => {
		const pick = (desc: INodeTypeDescription) => ({
			credentials: plain(desc.credentials),
			operation: plain(desc.properties.find((p) => p.name === 'operation')!.options!.map((o) => ({
				value: (o as { value: string }).value,
				action: (o as { action?: string }).action,
			}))),
		});
		expect(pick(versionOf(signer, 2).description)).toEqual(pick(versionOf(signer, 1).description));
	});
});

// ---------------------------------------------------------------------------------------
// Same run through both layouts
// ---------------------------------------------------------------------------------------

type Recorded = { url: string; method: string; body?: unknown };

function recordingHorizon(accounts: Record<string, { memoRequired?: boolean; trustlines?: string[] }>, payments: unknown[]) {
	const requests: Recorded[] = [];
	const fn = async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const qs = new URLSearchParams(
			Object.entries((req.qs ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
		).toString();
		requests.push({ url: qs ? `${url}?${qs}` : url, method: String(req.method ?? 'GET'), body: req.body });
		const u = new URL(url);
		const path = u.pathname.replace(/^\/+/, '');
		if (path === '') return { network_passphrase: PASSPHRASE };
		const tx = /^transactions\/([0-9a-f]{64})$/.exec(path);
		if (tx) {
			const row = (payments as Array<Record<string, unknown>>).find((p) => p.transaction_hash === tx[1]);
			if (row) return { hash: tx[1], successful: true, created_at: row.created_at, ledger: 1 };
		}
		if (path === 'fee_stats') return { last_ledger_base_fee: 100, fee_charged: { p50: 100 } };
		if (/^accounts\/[^/]+\/payments$/.test(path)) return { _embedded: { records: payments } };
		const m = /^accounts\/([^/]+)$/.exec(path);
		if (m && accounts[m[1]!]) {
			const spec = accounts[m[1]!]!;
			const data: Record<string, string> = spec.memoRequired ? { 'config.memo_required': 'MQ==' } : {};
			return {
				id: m[1],
				account_id: m[1],
				sequence: '100',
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
		throw new Error(`recordingHorizon: unexpected ${url}`);
	};
	return Object.assign(fn, { requests });
}

async function runStellar(
	version: number,
	saved: Record<string, unknown>,
	http: ReturnType<typeof recordingHorizon>,
	continueOnFail = false,
) {
	const params = resolve(stellar, version, saved);
	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: parameterReader(params),
		getCredentials: async () => ({ horizonUrl: HORIZON, networkPassphrase: PASSPHRASE }),
		getNode: () => ({ name: 'Stellar', typeVersion: version }),
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: http },
	};
	const out = await versionOf(stellar, version).execute!.call(ctx as never);
	return (out as Array<Array<{ json: Record<string, unknown> }>>)[0]!.map((item) => item.json);
}

/** Envelope fields a Build sets, without the time bounds (randomized on purpose). */
function envelopeFields(xdr: string) {
	const tx = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE) as sdk.Transaction;
	const op = tx.operations[0] as sdk.Operation.Payment;
	return {
		source: tx.source,
		fee: tx.fee,
		sequence: tx.sequence,
		memo:
			tx.memo.type === 'none'
				? null
				: { type: tx.memo.type, value: Buffer.from(tx.memo.value as Uint8Array).toString('utf8') },
		destination: op.destination,
		amount: op.amount,
		asset: op.asset.isNative() ? 'native' : `${op.asset.getCode()}:${op.asset.getIssuer()}`,
		window: Number(tx.timeBounds!.maxTime) - Math.floor(Date.now() / 1000),
	};
}

describe('Build gives the same envelope from both layouts', () => {
	const source = sdk.Keypair.random().publicKey();
	const dest = sdk.Keypair.random().publicKey();
	const issuer = sdk.Keypair.random().publicKey();
	const accounts = { [source]: {}, [dest]: { memoRequired: true, trustlines: [`USDC:${issuer}`] } };
	const required = {
		resource: 'payment',
		operation: 'buildPayment',
		sourceAccount: source,
		destination: dest,
		amount: '2.5',
		assetCode: 'USDC',
	};
	const optional = { assetIssuer: issuer, memo: 'ORDER-7', timeLimit: 600, fee: '250' };

	it('with every optional field set', async () => {
		const flatHttp = recordingHorizon(accounts, []);
		const [flat] = await runStellar(2, { ...required, ...optional }, flatHttp);
		const newHttp = recordingHorizon(accounts, []);
		const [v3] = await runStellar(3, { ...required, additionalFields: optional }, newHttp);
		const a = envelopeFields(String(flat!.transactionXdr));
		const b = envelopeFields(String(v3!.transactionXdr));
		expect(b).toMatchObject({ ...a, window: expect.any(Number) });
		// maxTime = now + Time Limit + a random salt of up to uniquenessSaltMaxForTimeLimit.
		for (const w of [a.window, b.window]) {
			expect(w).toBeGreaterThanOrEqual(600 - 5);
			expect(w).toBeLessThanOrEqual(600 + uniquenessSaltMaxForTimeLimit(600));
		}
		expect(b).toMatchObject({ fee: '250', memo: { type: 'text', value: 'ORDER-7' }, asset: `USDC:${issuer}` });
		expect(newHttp.requests.map((r) => r.url)).toEqual(flatHttp.requests.map((r) => r.url));
	});

	it('with no optional field set (an empty collection behaves like an untouched typeVersion 2 node)', async () => {
		const xlmAccounts = { [source]: {}, [dest]: {} };
		const base = { ...required, assetCode: 'XLM' };
		const flatHttp = recordingHorizon(xlmAccounts, []);
		const [flat] = await runStellar(2, base, flatHttp);
		const newHttp = recordingHorizon(xlmAccounts, []);
		const [v3] = await runStellar(3, base, newHttp);
		const a = envelopeFields(String(flat!.transactionXdr));
		const b = envelopeFields(String(v3!.transactionXdr));
		expect(b).toMatchObject({ ...a, window: expect.any(Number) });
		expect(b.memo).toBeNull();
		// Time Limit 300 when not set, in both layouts.
		for (const w of [a.window, b.window]) {
			expect(w).toBeGreaterThanOrEqual(300 - 5);
			expect(w).toBeLessThanOrEqual(300 + uniquenessSaltMaxForTimeLimit(300));
		}
		expect(newHttp.requests.map((r) => r.url)).toEqual(flatHttp.requests.map((r) => r.url));
	});

	it('refuses a credit asset without Asset Issuer in both layouts with the same text', async () => {
		const flat = await runStellar(2, required, recordingHorizon(accounts, []), true);
		const v3 = await runStellar(3, required, recordingHorizon(accounts, []), true);
		expect(v3).toEqual(flat);
		expect(String(v3[0]!.error)).toMatch(/Issuer/);
	});
});

describe('Check Paid gives the same requests and result from both layouts', () => {
	const account = sdk.Keypair.random().publicKey();
	const payer = sdk.Keypair.random().publicKey();
	const payment = (id: string, memo: string, createdAt: string) => ({
		id,
		paging_token: id,
		type: 'payment',
		transaction_successful: true,
		created_at: createdAt,
		transaction_hash: id.padStart(64, '0'),
		from: payer,
		to: account,
		amount: '3.0000000',
		asset_type: 'native',
		transaction: { memo_type: 'text', memo },
	});
	const payments = [
		payment('300', 'ORD-1', '2026-12-18T10:00:00Z'),
		payment('200', 'ORD-1', '2026-12-17T10:00:00Z'),
	];
	const required = { resource: 'payment', operation: 'checkPaid', accountId: account, amount: '3', assetCode: 'XLM' };

	it('with Memo, Memo Type, since bound and search settings', async () => {
		const optional = {
			memo: 'ORD-1',
			memoType: 'text',
			receivedAfter: '2026-12-18T00:00:00Z',
			searchLimit: 20,
			searchMaxPages: 2,
		};
		const flatHttp = recordingHorizon({}, payments);
		const flat = await runStellar(2, { ...required, ...optional }, flatHttp);
		const newHttp = recordingHorizon({}, payments);
		const v3 = await runStellar(3, { ...required, additionalFields: optional }, newHttp);
		expect(v3).toEqual(flat);
		expect(v3[0], JSON.stringify(v3[0])).toMatchObject({ paid: true });
		expect(newHttp.requests.map((r) => r.url)).toEqual(flatHttp.requests.map((r) => r.url));
		expect(newHttp.requests.map((r) => r.url).join(" ")).toMatch(/limit=20/);
	});

	it('Match Any Memo with Since Transaction Hash', async () => {
		const optional = { matchAnyMemo: true, sinceTransactionHash: '200'.padStart(64, '0') };
		const flatHttp = recordingHorizon({}, payments);
		const flat = await runStellar(2, { ...required, ...optional }, flatHttp);
		const newHttp = recordingHorizon({}, payments);
		const v3 = await runStellar(3, { ...required, additionalFields: optional }, newHttp);
		expect(v3).toEqual(flat);
		expect(v3[0], JSON.stringify(v3[0])).toMatchObject({ paid: true });
		expect(newHttp.requests.map((r) => r.url)).toEqual(flatHttp.requests.map((r) => r.url));
	});

	it('refuses an empty Memo without Match Any Memo, and Match Any Memo without a bound, in both layouts', async () => {
		for (const optional of [{}, { matchAnyMemo: true }]) {
			const flat = await runStellar(2, { ...required, ...optional }, recordingHorizon({}, payments), true);
			const v3 = await runStellar(
				3,
				{ ...required, additionalFields: optional },
				recordingHorizon({}, payments),
				true,
			);
			expect(v3).toEqual(flat);
			expect(String(v3[0]!.error)).toMatch(/Memo/);
		}
	});
});

describe('Stellar Signer reads its options from the typeVersion 2 layout', () => {
	const source = sdk.Keypair.random();
	const dest = sdk.Keypair.random().publicKey();

	async function sign(version: 1 | 2, parameters: Record<string, unknown>) {
		const { xdr, hash } = unsignedPayment({
			source,
			destination: dest,
			maxTime: Math.floor(Date.now() / 1000) + 600,
		});
		const httpRequest = (await import('vitest')).vi.fn(async (req: Record<string, unknown>) => {
			const url = String(req.url ?? '');
			if (String(req.method ?? 'GET') === 'POST') {
				return { statusCode: 200, headers: {}, body: { hash, successful: true, ledger: 7 } };
			}
			if (url.endsWith('/') || new URL(url).pathname === '/') return { network_passphrase: PASSPHRASE };
			if (url.includes('/accounts/')) return { id: dest, account_id: dest, sequence: '1', balances: [], data: {} };
			throw new Error(`unexpected ${url}`);
		});
		const ctx = signerContext({
			operation: 'sign',
			wallet: walletCredential(source, dest),
			items: [{ xdr }],
			httpRequest,
			parameters,
		});
		const out = await versionOf(signer, version).execute!.call(ctx as never);
		return { out: (out as Array<Array<{ json: Record<string, unknown> }>>)[0]!, posts: postCount(httpRequest) };
	}

	it('Sign does not submit when Submit to Horizon is not set, in either layout', async () => {
		expect((await sign(1, {})).posts).toBe(0);
		expect((await sign(2, {})).posts).toBe(0);
	});

	it('Sign submits when Submit to Horizon is on: top level on typeVersion 1, under Options on 2', async () => {
		expect((await sign(1, { submit: true })).posts).toBe(1);
		expect((await sign(2, { 'options.submit': true })).posts).toBe(1);
		// typeVersion 2 does not read the old top-level path.
		expect((await sign(2, { submit: true })).posts).toBe(0);
	});

	it('Sign with Submit to Horizon "false" as text does not submit on typeVersion 2', async () => {
		expect((await sign(2, { 'options.submit': 'false' })).posts).toBe(0);
	});
});

describe('Stellar Signer Submit reads Transaction Hash from Options on typeVersion 2', () => {
	async function submit(version: 1 | 2, parameters: Record<string, unknown>) {
		const built = signedPayment();
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			submit: { statusCode: 200, body: { hash: built.hash, successful: true, ledger: 1 } },
			// Submit reads the destination for its memo check before posting.
			accountId: built.destination,
		});
		const values: Record<string, unknown> = { operation: 'submit', transactionXdr: built.xdr, ...parameters };
		const resolved = resolve(signer, version, values);
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: parameterReader(resolved),
			getCredentials: async () => ({ horizonUrl: HORIZON, networkPassphrase: PASSPHRASE }),
			getNode: () => ({ name: 'Stellar Signer', typeVersion: version }),
			continueOnFail: () => true,
			helpers: { httpRequest },
		};
		const out = await versionOf(signer, version).execute!.call(ctx as never);
		const posts = httpRequest.mock.calls.filter(
			(c) => String((c[0] as Record<string, unknown>).method ?? 'GET') === 'POST',
		).length;
		return { json: (out as Array<Array<{ json: Record<string, unknown> }>>)[0]![0]!.json, posts, hash: built.hash };
	}

	it('submits when the option is not set, in both layouts', async () => {
		for (const run of [await submit(1, {}), await submit(2, {})]) {
			expect(run.posts, JSON.stringify(run.json)).toBe(1);
		}
	});

	it('refuses a Transaction Hash that does not match, before any POST, in both layouts', async () => {
		const wrong = 'ab'.repeat(32);
		const flat = await submit(1, { transactionHash: wrong });
		const v2 = await submit(2, { options: { transactionHash: wrong } });
		expect(flat.posts).toBe(0);
		expect(v2.posts).toBe(0);
		expect(String(v2.json.error).replaceAll(v2.hash, 'H')).toEqual(
			String(flat.json.error).replaceAll(flat.hash, 'H'),
		);
	});
});
