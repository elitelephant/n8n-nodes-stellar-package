/**
 * A value typed into a node field, or a Horizon URL whose host is a secret
 * seed, never comes back in an error message, a Continue On Fail item or a
 * request to Horizon. The canary is a valid secret seed made in memory and
 * never funded. Each case runs with Continue On Fail off (thrown error) and
 * on (error item), and checks the seed in any letter case and its first 20
 * characters.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { StellarInboundTrigger } from '../nodes/StellarInboundTrigger/StellarInboundTrigger.node';
import { testStellarWalletCredential } from '../credentials/horizonCredentialTest';

const PASSPHRASE = sdk.Networks.TESTNET;
const HORIZON = 'https://horizon-testnet.stellar.org';
const G_SOURCE = sdk.Keypair.random();
const G_DEST = sdk.Keypair.random().publicKey();
const G_ISSUER = sdk.Keypair.random().publicKey();

function newCanary(): string {
	return sdk.Keypair.random().secret();
}

/** True when any letter-case form of the seed, or its first 20 characters, is in the text. */
function holdsCanary(text: string, canary: string): boolean {
	const lower = text.toLowerCase();
	return lower.includes(canary.slice(0, 20).toLowerCase());
}

function safeJson(value: unknown): string {
	const seen = new WeakSet<object>();
	return JSON.stringify(value, (_k, v: unknown) => {
		if (typeof v === 'bigint') return v.toString();
		if (v && typeof v === 'object') {
			if (seen.has(v)) return '[cycle]';
			seen.add(v);
		}
		return v;
	}) ?? '';
}

/** Every text n8n can save, log or hand to a model from a thrown node error. */
function errorDump(error: unknown): string {
	if (!(error instanceof Error)) return safeJson(error);
	const e = error as Error & Record<string, unknown>;
	const parts: unknown[] = [e.message, e.stack, e.description, e.messages, e.context, e.errorResponse];
	if (e.cause instanceof Error) parts.push(errorDump(e.cause));
	else parts.push(e.cause);
	const own: Record<string, unknown> = {};
	for (const key of Object.keys(e)) {
		if (key === 'node') continue;
		own[key] = e[key];
	}
	parts.push(own);
	return safeJson(parts);
}

type Recorder = ReturnType<typeof vi.fn>;

/** Fake Horizon that answers the reads Build, Check Paid, Sign and Submit need, and records requests. */
function fakeHorizon(): Recorder {
	return vi.fn(async (req: Record<string, unknown>) => {
		const url = String(req.url ?? '');
		const method = String(req.method ?? 'GET').toUpperCase();
		const path = new URL(url).pathname.replace(/\/+$/, '');
		if (method === 'GET' && path === '') return { network_passphrase: PASSPHRASE };
		if (method === 'GET' && path === '/fee_stats') {
			return { last_ledger_base_fee: '100', fee_charged: { p50: '100', mode: '100' } };
		}
		const account = /^\/accounts\/([^/]+)$/.exec(path);
		if (method === 'GET' && account) {
			return {
				id: account[1],
				account_id: account[1],
				sequence: '1',
				balances: [{ asset_type: 'native', balance: '1000' }],
				data: {},
				data_attr: {},
			};
		}
		if (method === 'GET' && /^\/accounts\/[^/]+\/payments$/.test(path)) {
			return { _embedded: { records: [] } };
		}
		if (method === 'GET' && /^\/transactions\/[^/]+$/.test(path)) {
			const err = new Error('Request failed with status code 404') as Error & {
				statusCode?: number;
				response?: { status: number; data: unknown };
			};
			err.statusCode = 404;
			err.response = { status: 404, data: { status: 404, title: 'Resource Missing' } };
			throw err;
		}
		throw new Error(`fake Horizon: unexpected ${method} ${path}`);
	});
}

function requestsDump(http: Recorder): string {
	return safeJson(http.mock.calls.map((c) => c[0]));
}

type RunResult = { items?: unknown; error?: unknown };

async function settle(run: () => Promise<unknown>): Promise<RunResult> {
	try {
		return { items: await run() };
	} catch (error) {
		return { error };
	}
}

function outputDump(result: RunResult): string {
	return `${safeJson(result.items)}\n${errorDump(result.error)}`;
}

const BUILD_BASE: Record<string, unknown> = {
	operation: 'buildPayment',
	sourceAccount: G_SOURCE.publicKey(),
	destination: G_DEST,
	amount: '1',
	assetCode: 'XLM',
	assetIssuer: '',
	memo: '',
	timeLimit: 300,
	fee: '',
};

const CHECK_PAID_BASE: Record<string, unknown> = {
	operation: 'checkPaid',
	accountId: G_DEST,
	amount: '1',
	assetCode: 'XLM',
	assetIssuer: '',
	memo: 'ORDER-1',
	matchAnyMemo: false,
	memoType: 'text',
	receivedAfter: '',
	sinceTransactionHash: '',
	sinceCursor: '',
	searchLimit: 50,
	searchMaxPages: 5,
};

function stellarContext(opts: {
	parameters: Record<string, unknown>;
	http: Recorder;
	continueOnFail: boolean;
	horizonUrl?: string;
	networkPassphrase?: string;
}) {
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (Object.prototype.hasOwnProperty.call(opts.parameters, name)) return opts.parameters[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials: vi.fn(async () => ({
			horizonUrl: opts.horizonUrl ?? HORIZON,
			networkPassphrase: opts.networkPassphrase ?? PASSPHRASE,
		})),
		getNode: () => ({ name: 'Stellar' }),
		continueOnFail: () => opts.continueOnFail,
		helpers: { httpRequest: opts.http },
	};
}

type FieldCase = { name: string; parameters: (canary: string) => Record<string, unknown> };

const STELLAR_FIELD_CASES: FieldCase[] = [
	{
		name: 'Get Transaction: Transaction Hash',
		parameters: (c) => ({ operation: 'getTransaction', transactionHash: c }),
	},
	{ name: 'Get Account: Account ID', parameters: (c) => ({ operation: 'getAccount', accountId: c }) },
	{
		name: 'Get Account: Simplify given as text',
		parameters: (c) => ({ operation: 'getAccount', accountId: G_DEST, simplify: c }),
	},
	{
		name: 'Get Payments: Account ID',
		parameters: (c) => ({ operation: 'getPayments', accountId: c, limit: 10 }),
	},
	{
		name: 'Get Payments: Limit',
		parameters: (c) => ({ operation: 'getPayments', accountId: G_DEST, limit: c }),
	},
	{
		name: 'Get Payments: Simplify given as text',
		parameters: (c) => ({ operation: 'getPayments', accountId: G_DEST, limit: 10, simplify: c }),
	},
	{ name: 'Build: Amount', parameters: (c) => ({ ...BUILD_BASE, amount: c }) },
	{ name: 'Build: Time Limit', parameters: (c) => ({ ...BUILD_BASE, timeLimit: c }) },
	{
		name: 'Build: Asset Issuer',
		parameters: (c) => ({ ...BUILD_BASE, assetCode: 'USDC', assetIssuer: c }),
	},
	{
		name: 'Build: Asset Code',
		parameters: (c) => ({ ...BUILD_BASE, assetCode: c, assetIssuer: G_ISSUER }),
	},
	{ name: 'Build: Fee', parameters: (c) => ({ ...BUILD_BASE, fee: c }) },
	{ name: 'Build: Memo', parameters: (c) => ({ ...BUILD_BASE, memo: c }) },
	{ name: 'Build: Source Account', parameters: (c) => ({ ...BUILD_BASE, sourceAccount: c }) },
	{ name: 'Build: Destination', parameters: (c) => ({ ...BUILD_BASE, destination: c }) },
	{ name: 'Check Paid: Amount', parameters: (c) => ({ ...CHECK_PAID_BASE, amount: c }) },
	{ name: 'Check Paid: Memo Type', parameters: (c) => ({ ...CHECK_PAID_BASE, memoType: c }) },
	{ name: 'Check Paid: Memo', parameters: (c) => ({ ...CHECK_PAID_BASE, memo: c }) },
	{
		name: 'Check Paid: Since Transaction Hash',
		parameters: (c) => ({ ...CHECK_PAID_BASE, sinceTransactionHash: c }),
	},
	{ name: 'Check Paid: Since Cursor', parameters: (c) => ({ ...CHECK_PAID_BASE, sinceCursor: c }) },
	{
		name: 'Check Paid: Received After',
		parameters: (c) => ({ ...CHECK_PAID_BASE, receivedAfter: c }),
	},
	{ name: 'Check Paid: Asset Code', parameters: (c) => ({ ...CHECK_PAID_BASE, assetCode: c, assetIssuer: G_ISSUER }) },
	{
		name: 'Check Paid: Asset Issuer',
		parameters: (c) => ({ ...CHECK_PAID_BASE, assetCode: 'USDC', assetIssuer: c }),
	},
	{ name: 'Check Paid: Account ID', parameters: (c) => ({ ...CHECK_PAID_BASE, accountId: c }) },
	{
		name: 'Check Paid: Match Any Memo given as text, with a since bound',
		parameters: (c) => ({
			...CHECK_PAID_BASE,
			memo: '',
			matchAnyMemo: c,
			receivedAfter: '2020-01-01T00:00:00Z',
		}),
	},
	{ name: 'Operation', parameters: (c) => ({ operation: c }) },
];

describe('Stellar node fields: a typed value is never repeated', () => {
	for (const field of STELLAR_FIELD_CASES) {
		for (const continueOnFail of [false, true]) {
			it(`${field.name} (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
				const canary = newCanary();
				const http = fakeHorizon();
				const ctx = stellarContext({ parameters: field.parameters(canary), http, continueOnFail });
				const result = await settle(() => new StellarV1().execute.call(ctx as never));
				expect(holdsCanary(outputDump(result), canary)).toBe(false);
				expect(holdsCanary(requestsDump(http), canary)).toBe(false);
			});
		}
	}
});

/** A plain value that is not key-shaped: no field may repeat any value, not only seeds. */
const PLAIN_MARKER = 'zz-marker-7q4xw';

const PLAIN_VALUE_CASES: FieldCase[] = [
	{
		name: 'Get Transaction: Transaction Hash',
		parameters: (m) => ({ operation: 'getTransaction', transactionHash: m }),
	},
	{ name: 'Build: Amount', parameters: (m) => ({ ...BUILD_BASE, amount: m }) },
	{ name: 'Build: Amount with too many decimals', parameters: () => ({ ...BUILD_BASE, amount: '1.123456789' }) },
	{ name: 'Build: Time Limit', parameters: (m) => ({ ...BUILD_BASE, timeLimit: m }) },
	{
		name: 'Build: Asset Issuer',
		parameters: (m) => ({ ...BUILD_BASE, assetCode: 'USDC', assetIssuer: m }),
	},
	{ name: 'Check Paid: Amount', parameters: (m) => ({ ...CHECK_PAID_BASE, amount: m }) },
	{ name: 'Check Paid: Memo Type', parameters: (m) => ({ ...CHECK_PAID_BASE, memoType: m }) },
	{
		name: 'Check Paid: Since Transaction Hash',
		parameters: (m) => ({ ...CHECK_PAID_BASE, sinceTransactionHash: m }),
	},
	{ name: 'Operation', parameters: (m) => ({ operation: m }) },
];

describe('Stellar node fields: a plain typed value is never repeated either', () => {
	for (const field of PLAIN_VALUE_CASES) {
		for (const continueOnFail of [false, true]) {
			it(`${field.name} (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
				const params = field.parameters(PLAIN_MARKER);
				const typed = String(Object.values(params).find((v) => v === PLAIN_MARKER) ?? params.amount);
				const http = fakeHorizon();
				const ctx = stellarContext({ parameters: params, http, continueOnFail });
				const result = await settle(() => new StellarV1().execute.call(ctx as never));
				expect(result.error !== undefined || result.items !== undefined).toBe(true);
				const dump = outputDump(result);
				expect(dump).not.toContain(typed);
			});
		}
	}
});

function unsignedPayment(source: sdk.Keypair): { xdr: string; hash: string } {
	const tx = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '9'), {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 300 },
	})
		.addOperation(
			sdk.Operation.payment({ destination: G_DEST, asset: sdk.Asset.native(), amount: '1' }),
		)
		.build();
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

function walletFor(source: sdk.Keypair, overrides: Record<string, unknown> = {}) {
	return {
		secretKey: source.secret(),
		horizonUrl: HORIZON,
		networkPassphrase: PASSPHRASE,
		maxAmounts: 'XLM=10',
		allowedDestinations: G_DEST,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
		...overrides,
	};
}

function signerCtx(opts: {
	parameters: Record<string, unknown>;
	http: Recorder;
	continueOnFail: boolean;
	wallet?: Record<string, unknown>;
	api?: Record<string, unknown>;
}) {
	return {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (Object.prototype.hasOwnProperty.call(opts.parameters, name)) return opts.parameters[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials: vi.fn(async (name: string) => {
			if (name === 'stellarWalletApi' && opts.wallet) return opts.wallet;
			if (name === 'stellarApi' && opts.api) return opts.api;
			throw new Error(`no credential ${name}`);
		}),
		getNode: () => ({ name: 'Stellar Signer' }),
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail,
		helpers: { httpRequest: opts.http },
	};
}

type SignerCase = {
	name: string;
	run: (canary: string, continueOnFail: boolean, http: Recorder) => ReturnType<typeof signerCtx>;
};

const API_CREDENTIAL = { horizonUrl: HORIZON, networkPassphrase: PASSPHRASE };

const SIGNER_FIELD_CASES: SignerCase[] = [
	{
		name: 'Submit: Transaction Hash (checked against a valid envelope)',
		run: (c, continueOnFail, http) =>
			signerCtx({
				parameters: {
					operation: 'submit',
					transactionXdr: unsignedPayment(G_SOURCE).xdr,
					transactionHash: c,
				},
				http,
				continueOnFail,
				api: API_CREDENTIAL,
			}),
	},
	{
		name: 'Submit: Transaction XDR',
		run: (c, continueOnFail, http) =>
			signerCtx({
				parameters: { operation: 'submit', transactionXdr: c, transactionHash: '' },
				http,
				continueOnFail,
				api: API_CREDENTIAL,
			}),
	},
	{
		name: 'Submit: Operation',
		run: (c, continueOnFail, http) =>
			signerCtx({ parameters: { operation: c }, http, continueOnFail, api: API_CREDENTIAL }),
	},
	{
		name: 'Sign: Submit to Horizon toggle given as text',
		run: (c, continueOnFail, http) =>
			signerCtx({
				parameters: { operation: 'sign', transactionXdr: unsignedPayment(G_SOURCE).xdr, submit: c },
				http,
				continueOnFail,
				wallet: walletFor(G_SOURCE),
			}),
	},
	{
		name: 'Sign: Transaction XDR',
		run: (c, continueOnFail, http) =>
			signerCtx({
				parameters: { operation: 'sign', transactionXdr: c, submit: false },
				http,
				continueOnFail,
				wallet: walletFor(G_SOURCE),
			}),
	},
];

describe('Stellar Signer fields: a plain typed value is never repeated either', () => {
	const cases: Array<[string, (continueOnFail: boolean, http: Recorder) => ReturnType<typeof signerCtx>, string]> = [
		[
			'Submit: Transaction Hash that is valid hex but not this envelope',
			(continueOnFail, http) =>
				signerCtx({
					parameters: {
						operation: 'submit',
						transactionXdr: unsignedPayment(G_SOURCE).xdr,
						transactionHash: 'AB'.repeat(32),
					},
					http,
					continueOnFail,
					api: API_CREDENTIAL,
				}),
			'ab'.repeat(32),
		],
		[
			'Sign: Submit to Horizon toggle given as text',
			(continueOnFail, http) =>
				signerCtx({
					parameters: {
						operation: 'sign',
						transactionXdr: unsignedPayment(G_SOURCE).xdr,
						submit: PLAIN_MARKER,
					},
					http,
					continueOnFail,
					wallet: walletFor(G_SOURCE),
				}),
			PLAIN_MARKER,
		],
	];
	for (const [name, make, typed] of cases) {
		for (const continueOnFail of [false, true]) {
			it(`${name} (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
				const http = fakeHorizon();
				const result = await settle(() =>
					new StellarSignerV1().execute.call(make(continueOnFail, http) as never),
				);
				expect(result.error !== undefined || result.items !== undefined).toBe(true);
				expect(outputDump(result).toLowerCase()).not.toContain(typed.toLowerCase());
			});
		}
	}
});

describe('Stellar Signer fields: a typed value is never repeated', () => {
	for (const field of SIGNER_FIELD_CASES) {
		for (const continueOnFail of [false, true]) {
			it(`${field.name} (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
				const canary = newCanary();
				const http = fakeHorizon();
				const ctx = field.run(canary, continueOnFail, http);
				const result = await settle(() => new StellarSignerV1().execute.call(ctx as never));
				expect(holdsCanary(outputDump(result), canary)).toBe(false);
				expect(holdsCanary(requestsDump(http), canary)).toBe(false);
			});
		}
	}
});

type NetworkFault = { name: string; make: (host: string) => Error };

function faultWithCode(message: string, code: string): Error {
	const err = new Error(message) as Error & { code?: string };
	err.code = code;
	return err;
}

const NETWORK_FAULTS: NetworkFault[] = [
	{ name: 'host not found', make: (h) => faultWithCode(`getaddrinfo ENOTFOUND ${h}`, 'ENOTFOUND') },
	{ name: 'connection refused', make: (h) => faultWithCode(`connect ECONNREFUSED ${h}:443`, 'ECONNREFUSED') },
	{ name: 'timeout', make: (h) => faultWithCode(`timeout of 30000ms exceeded (${h})`, 'ECONNABORTED') },
	{
		name: 'certificate error',
		make: (h) =>
			faultWithCode(
				`Hostname/IP does not match certificate's altnames: Host: ${h}. is not in the cert's altnames`,
				'ERR_TLS_CERT_ALTNAME_INVALID',
			),
	},
];

function failingHttp(fault: NetworkFault, host: string): Recorder {
	return vi.fn(async () => {
		throw fault.make(host);
	});
}

type NetworkEntry = {
	name: string;
	run: (horizonUrl: string, http: Recorder, continueOnFail: boolean) => Promise<unknown>;
};

const NETWORK_ENTRIES: NetworkEntry[] = [
	{
		name: 'Stellar Get Account',
		run: (horizonUrl, http, continueOnFail) =>
			new StellarV1().execute.call(
				stellarContext({
					parameters: { operation: 'getAccount', accountId: G_DEST },
					http,
					continueOnFail,
					horizonUrl,
				}) as never,
			),
	},
	...(['sign', 'signAndSubmit'] as const).map((operation) => ({
		name: `Signer ${operation === 'sign' ? 'Sign' : 'Sign and Submit'}`,
		run: (horizonUrl: string, http: Recorder, continueOnFail: boolean) =>
			new StellarSignerV1().execute.call(
				signerCtx({
					parameters: { operation, transactionXdr: unsignedPayment(G_SOURCE).xdr, submit: false },
					http,
					continueOnFail,
					wallet: walletFor(G_SOURCE, { horizonUrl }),
				}) as never,
			),
	})),
	{
		name: 'Signer Submit',
		run: (horizonUrl, http, continueOnFail) =>
			new StellarSignerV1().execute.call(
				signerCtx({
					parameters: {
						operation: 'submit',
						transactionXdr: unsignedPayment(G_SOURCE).xdr,
						transactionHash: '',
					},
					http,
					continueOnFail,
					api: { horizonUrl, networkPassphrase: PASSPHRASE },
				}) as never,
			),
	},
	{
		name: 'Trigger poll',
		run: (horizonUrl, http) =>
			new StellarInboundTrigger().poll.call({
				getCredentials: async () => ({ horizonUrl, networkPassphrase: PASSPHRASE }),
				getNodeParameter: () => G_DEST,
				getWorkflowStaticData: () => ({}),
				getMode: () => 'trigger',
				declareBoundedPoll: vi.fn(),
				helpers: { httpRequest: http },
				getNode: () => ({ name: 'Stellar Trigger' }),
			} as never),
	},
];

describe('Horizon URL host that is a secret seed: network failures never repeat it', () => {
	for (const entry of NETWORK_ENTRIES) {
		for (const fault of NETWORK_FAULTS) {
			for (const continueOnFail of [false, true]) {
				if (entry.name === 'Trigger poll' && continueOnFail) continue;
				it(`${entry.name}, ${fault.name} (Continue On Fail ${continueOnFail ? 'on' : 'off'})`, async () => {
					const canary = newCanary();
					const host = `${canary.toLowerCase()}.example`;
					const http = failingHttp(fault, host);
					const result = await settle(() => entry.run(`https://${host}`, http, continueOnFail));
					expect(result.error !== undefined || result.items !== undefined).toBe(true);
					expect(holdsCanary(outputDump(result), canary)).toBe(false);
				});
			}
		}
	}

	it('the message still says what went wrong (host not found)', async () => {
		const canary = newCanary();
		const host = `${canary.toLowerCase()}.example`;
		const http = failingHttp(NETWORK_FAULTS[0]!, host);
		const result = await settle(() =>
			new StellarV1().execute.call(
				stellarContext({
					parameters: { operation: 'getAccount', accountId: G_DEST },
					http,
					continueOnFail: false,
					horizonUrl: `https://${host}`,
				}) as never,
			),
		);
		expect((result.error as Error).message).toMatch(/host not found/i);
		expect((result.error as Error).message).toMatch(/ENOTFOUND/);
	});

	it('Wallet credential Test never repeats a seed-shaped Horizon URL or passphrase', async () => {
		const canary = newCanary();
		const source = sdk.Keypair.random();
		const result = await testStellarWalletCredential({
			id: '1',
			name: 'w',
			type: 'stellarWalletApi',
			data: walletFor(source, {
				horizonUrl: `https://${canary.toLowerCase()}.example`,
				networkPassphrase: ` ${canary} `,
			}),
		} as never);
		expect(holdsCanary(safeJson(result), canary)).toBe(false);
	});
});

describe('values already refused without repeating them stay that way', () => {
	for (const continueOnFail of [false, true]) {
		const mode = `Continue On Fail ${continueOnFail ? 'on' : 'off'}`;

		it(`secret seed in Network Passphrase, Stellar node (${mode})`, async () => {
			const canary = newCanary();
			const http = fakeHorizon();
			const ctx = stellarContext({
				parameters: { operation: 'getAccount', accountId: G_DEST },
				http,
				continueOnFail,
				networkPassphrase: ` ${canary} `,
			});
			const result = await settle(() => new StellarV1().execute.call(ctx as never));
			expect(result.error !== undefined || result.items !== undefined).toBe(true);
			expect(holdsCanary(outputDump(result), canary)).toBe(false);
			expect(holdsCanary(requestsDump(http), canary)).toBe(false);
		});

		it(`secret seed in Network Passphrase, Signer Sign and Submit (${mode})`, async () => {
			const canary = newCanary();
			const http = fakeHorizon();
			const ctx = signerCtx({
				parameters: { operation: 'sign', transactionXdr: unsignedPayment(G_SOURCE).xdr, submit: false },
				http,
				continueOnFail,
				wallet: walletFor(G_SOURCE, { networkPassphrase: `${canary} ` }),
			});
			const result = await settle(() => new StellarSignerV1().execute.call(ctx as never));
			expect(holdsCanary(outputDump(result), canary)).toBe(false);
			const submitCtx = signerCtx({
				parameters: {
					operation: 'submit',
					transactionXdr: unsignedPayment(G_SOURCE).xdr,
					transactionHash: '',
				},
				http,
				continueOnFail,
				api: { horizonUrl: HORIZON, networkPassphrase: canary },
			});
			const submitted = await settle(() => new StellarSignerV1().execute.call(submitCtx as never));
			expect(holdsCanary(outputDump(submitted), canary)).toBe(false);
			expect(holdsCanary(requestsDump(http), canary)).toBe(false);
		});

		for (const operation of ['getAccount', 'getPayments', 'checkPaid'] as const) {
			it(`secret seed in Account ID, ${operation}: refused before any account request (${mode})`, async () => {
				const canary = newCanary();
				const http = fakeHorizon();
				const parameters =
					operation === 'checkPaid'
						? { ...CHECK_PAID_BASE, accountId: canary.toLowerCase() }
						: { operation, accountId: canary.toLowerCase(), limit: 10 };
				const ctx = stellarContext({ parameters, http, continueOnFail });
				const result = await settle(() => new StellarV1().execute.call(ctx as never));
				expect(holdsCanary(outputDump(result), canary)).toBe(false);
				expect(requestsDump(http)).not.toMatch(/\/accounts\//);
			});
		}
	}

	it('secret seed in the Trigger Account ID or passphrase: no echo, no account request', async () => {
		for (const field of ['accountId', 'networkPassphrase'] as const) {
			const canary = newCanary();
			const http = fakeHorizon();
			const result = await settle(() =>
				new StellarInboundTrigger().poll.call({
					getCredentials: async () => ({
						horizonUrl: HORIZON,
						networkPassphrase: field === 'networkPassphrase' ? canary : PASSPHRASE,
					}),
					getNodeParameter: () => (field === 'accountId' ? canary : G_DEST),
					getWorkflowStaticData: () => ({}),
					getMode: () => 'trigger',
					declareBoundedPoll: vi.fn(),
					helpers: { httpRequest: http },
					getNode: () => ({ name: 'Stellar Trigger' }),
				} as never),
			);
			expect(result.error).toBeDefined();
			expect(holdsCanary(outputDump(result), canary)).toBe(false);
			expect(requestsDump(http)).not.toMatch(/\/accounts\//);
		}
	});
});
