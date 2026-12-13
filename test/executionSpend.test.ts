/**
 * Execution-scoped Maximum Amounts: flow-context helpers + cross-execute Sign.
 * Fake Horizon only — no live network, no seeds in fixtures.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	EXECUTION_SPEND_KEY_PREFIX,
	getExecutionFlowContext,
	loadExecutionSpend,
	saveExecutionSpend,
	walletCredentialSpendScopeKey,
} = require(join(root, 'dist/nodes/StellarSigner/executionSpend.js')) as typeof import('../nodes/StellarSigner/executionSpend');

const { StellarSigner } = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;
const FUTURE = Math.floor(Date.now() / 1000) + 300;

function buildPayment(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	sequence?: string;
}): { xdr: string; hash: string } {
	const account = new sdk.Account(opts.source.publicKey(), opts.sequence ?? '10');
	const tx = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: FUTURE },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: opts.destination,
				asset: sdk.Asset.native(),
				amount: opts.amount,
			}),
		)
		.build();
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

function walletFor(source: ReturnType<typeof sdk.Keypair.random>, dest: string, maxXlm = '1') {
	return {
		secretKey: source.secret(),
		horizonUrl: 'https://horizon-testnet.stellar.org',
		networkPassphrase: PASSPHRASE,
		maxAmounts: `XLM=${maxXlm}`,
		allowedDestinations: dest,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	};
}

function createSignCtx(opts: {
	wallet: Record<string, unknown>;
	items: Array<{ xdr: string }>;
	continueOnFail?: boolean;
	httpRequest: ReturnType<typeof fakeHorizonHttp>;
	/** Shared bag for getContext('flow'); omit to simulate isolated execute. */
	flowContext?: Record<string, unknown>;
	credentialId?: string;
	isToolExecution?: boolean;
}) {
	const node = {
		name: 'Stellar Signer',
		credentials: opts.credentialId
			? { stellarWalletApi: { id: opts.credentialId, name: 'Wallet' } }
			: undefined,
	};
	return {
		getInputData: () => opts.items.map(() => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return opts.items[itemIndex]?.xdr ?? '';
			if (name === 'submit') return false;
			if (name === 'transactionHash') return '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected ${name}`);
		},
		getCredentials: vi.fn(async () => opts.wallet),
		getNode: () => node,
		isToolExecution: () => opts.isToolExecution === true,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest: opts.httpRequest },
		...(opts.flowContext
			? {
					getContext: (type: string) => {
						if (type !== 'flow') throw new Error(`unexpected context ${type}`);
						return opts.flowContext!;
					},
				}
			: {}),
	};
}

describe('executionSpend helpers', () => {
	it('keys by credential id when present', () => {
		const key = walletCredentialSpendScopeKey({
			node: { credentials: { stellarWalletApi: { id: 'abc-123' } } },
			walletPublicKey: 'G' + 'A'.repeat(55),
			networkPassphrase: PASSPHRASE,
		});
		expect(key).toBe(`${EXECUTION_SPEND_KEY_PREFIX}id:abc-123`);
	});

	it('falls back to G + passphrase when credential id missing', () => {
		const g = 'G' + 'B'.repeat(55);
		const key = walletCredentialSpendScopeKey({
			walletPublicKey: g,
			networkPassphrase: PASSPHRASE,
		});
		expect(key).toBe(`${EXECUTION_SPEND_KEY_PREFIX}G:${g}|pass:${PASSPHRASE}`);
	});

	it('round-trips spent map as decimal strings', () => {
		const flow: Record<string, unknown> = {};
		const key = `${EXECUTION_SPEND_KEY_PREFIX}id:t`;
		const spent = new Map<string, bigint>([['XLM', 1_500_000n]]);
		saveExecutionSpend(flow, key, spent);
		expect(flow[key]).toEqual({ XLM: '1500000' });
		const loaded = loadExecutionSpend(flow, key);
		expect(loaded.get('XLM')).toBe(1_500_000n);
	});

	it('getExecutionFlowContext returns shared bag when getContext exists', () => {
		const bag = { existing: true };
		const got = getExecutionFlowContext({ getContext: () => bag });
		expect(got).toBe(bag);
	});

	it('getExecutionFlowContext returns ephemeral object without getContext', () => {
		const a = getExecutionFlowContext({});
		const b = getExecutionFlowContext({});
		expect(a).toEqual({});
		expect(b).toEqual({});
		expect(a).not.toBe(b);
	});
});

describe('execution-scoped Maximum Amounts across Sign executes', () => {
	it('two sequential executeSign calls sharing flow context accumulate', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const first = buildPayment({ source, destination: dest, amount: '0.6', sequence: '11' });
		const second = buildPayment({ source, destination: dest, amount: '0.3', sequence: '12' });
		const flowContext: Record<string, unknown> = {};
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		const out1 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: first.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'wallet-1',
			}) as never,
		);
		expect(out1[0][0].json).toMatchObject({ refused: false });
		expect(typeof (out1[0][0].json as { signedXdr?: string }).signedXdr).toBe('string');

		const out2 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: second.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'wallet-1',
			}) as never,
		);
		expect(out2[0][0].json).toMatchObject({ refused: false });

		const scope = `${EXECUTION_SPEND_KEY_PREFIX}id:wallet-1`;
		const stored = flowContext[scope] as Record<string, string>;
		// 0.6 + 0.3 XLM = 9_000_000 stroops
		expect(stored.XLM).toBe('9000000');
	});

	it('refuses when a second execute would exceed the shared execution budget', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const first = buildPayment({ source, destination: dest, amount: '0.6', sequence: '21' });
		const second = buildPayment({ source, destination: dest, amount: '0.6', sequence: '22' });
		const flowContext: Record<string, unknown> = {};
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		const out1 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: first.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'wallet-cap',
				continueOnFail: true,
			}) as never,
		);
		expect(out1[0][0].json).toMatchObject({ refused: false });

		const out2 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: second.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'wallet-cap',
				continueOnFail: true,
			}) as never,
		);
		const json = out2[0][0].json as Record<string, unknown>;
		expect(String(json.error ?? '')).toMatch(
			/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/,
		);
		expect(json).not.toHaveProperty('signedXdr');
		const details = (json.details ?? {}) as Record<string, unknown>;
		const description = String(details.description ?? '');
		expect(description).toMatch(/workflow execution/i);
		expect(description).not.toMatch(/split across runs/i);
	});

	it('without shared flow context, isolated executes each get a full cupo', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const first = buildPayment({ source, destination: dest, amount: '0.6', sequence: '31' });
		const second = buildPayment({ source, destination: dest, amount: '0.6', sequence: '32' });
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		const out1 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: first.xdr }],
				httpRequest,
				credentialId: 'isolated',
			}) as never,
		);
		expect(out1[0][0].json).toMatchObject({ refused: false });

		// No getContext → each call uses an ephemeral bag (documented residual for non-n8n hosts).
		const out2 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: second.xdr }],
				httpRequest,
				credentialId: 'isolated',
			}) as never,
		);
		expect(out2[0][0].json).toMatchObject({ refused: false });
	});

	it('Agent-style tool executes share the same flow budget (isToolExecution mock)', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const a = buildPayment({ source, destination: dest, amount: '0.7', sequence: '41' });
		const b = buildPayment({ source, destination: dest, amount: '0.7', sequence: '42' });
		const flowContext: Record<string, unknown> = {};
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		const out1 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: a.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'agent-wallet',
				isToolExecution: true,
				continueOnFail: true,
			}) as never,
		);
		expect(out1[0][0].json).toMatchObject({ refused: false, asTool: true });

		const out2 = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: b.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'agent-wallet',
				isToolExecution: true,
				continueOnFail: true,
			}) as never,
		);
		expect(String((out2[0][0].json as { error?: string }).error ?? '')).toMatch(
			/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/,
		);
	});

	it('different credential ids keep independent budgets in the same flow', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const payment = buildPayment({ source, destination: dest, amount: '0.8', sequence: '51' });
		const flowContext: Record<string, unknown> = {};
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		const outA = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: payment.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'cred-a',
			}) as never,
		);
		expect(outA[0][0].json).toMatchObject({ refused: false });

		const outB = await node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: payment.xdr }],
				httpRequest,
				flowContext,
				credentialId: 'cred-b',
			}) as never,
		);
		expect(outB[0][0].json).toMatchObject({ refused: false });
	});

	it('parallel Sign branches reload spend before commit (shared flow cupo)', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const a = buildPayment({ source, destination: dest, amount: '0.6', sequence: '61' });
		const b = buildPayment({ source, destination: dest, amount: '0.6', sequence: '62' });
		const flowContext: Record<string, unknown> = {};
		const wallet = walletFor(source, dest, '1');
		const node = new StellarSigner();

		let releaseSep!: () => void;
		const sepGate = new Promise<void>((resolve) => {
			releaseSep = resolve;
		});
		let waitingOnSep = 0;
		let notifyBothWaiting!: () => void;
		const bothWaiting = new Promise<void>((resolve) => {
			notifyBothWaiting = resolve;
		});

		const httpRequest = vi.fn(async (req: Record<string, unknown>) => {
			const url = String(req.url ?? '');
			const method = String(req.method ?? 'GET').toUpperCase();
			if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
				return { network_passphrase: PASSPHRASE };
			}
			if (method === 'GET' && url.includes(`/accounts/${dest}`)) {
				waitingOnSep += 1;
				if (waitingOnSep >= 2) notifyBothWaiting();
				await sepGate;
				return { id: dest, account_id: dest, data: {}, data_attr: {} };
			}
			throw new Error(`unexpected ${method} ${url}`);
		});

		const p1 = node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: a.xdr }],
				httpRequest: httpRequest as never,
				flowContext,
				credentialId: 'race-wallet',
				continueOnFail: true,
			}) as never,
		);
		const p2 = node.execute.call(
			createSignCtx({
				wallet,
				items: [{ xdr: b.xdr }],
				httpRequest: httpRequest as never,
				flowContext,
				credentialId: 'race-wallet',
				continueOnFail: true,
			}) as never,
		);

		await bothWaiting;
		releaseSep();
		const [out1, out2] = await Promise.all([p1, p2]);
		const results = [out1[0][0].json, out2[0][0].json] as Array<Record<string, unknown>>;
		const signed = results.filter((j) => j.refused === false && typeof j.signedXdr === 'string');
		const refused = results.filter((j) =>
			/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/.test(String(j.error ?? '')),
		);
		expect(signed).toHaveLength(1);
		expect(refused).toHaveLength(1);
		const scope = `${EXECUTION_SPEND_KEY_PREFIX}id:race-wallet`;
		const stored = flowContext[scope] as Record<string, string>;
		// Only one 0.6 XLM commit must land (6_000_000 stroops).
		expect(stored.XLM).toBe('6000000');
	});

	it('Sign refuses when SEP-29 destination probe returns 404', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const payment = buildPayment({ source, destination: dest, amount: '0.1', sequence: '71' });
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			accountStatus: 404,
		});
		const node = new StellarSigner();
		const out = await node.execute.call(
			createSignCtx({
				wallet: walletFor(source, dest, '10'),
				items: [{ xdr: payment.xdr }],
				httpRequest,
				continueOnFail: true,
			}) as never,
		);
		const json = out[0][0].json as Record<string, unknown>;
		expect(String(json.error ?? '')).toMatch(/does not exist on this Horizon|HTTP 404|destination_not_found|SEP-29/i);
		expect(json).not.toHaveProperty('signedXdr');
		const details = (json.details ?? {}) as Record<string, unknown>;
		expect(details.kind === 'destination_not_found' || String(json.error).includes('404')).toBe(
			true,
		);
	});
});

describe('reloadExecutionSpend helper', () => {
	const { reloadExecutionSpend } = require(join(
		root,
		'dist/nodes/StellarSigner/executionSpend.js',
	)) as typeof import('../nodes/StellarSigner/executionSpend');

	it('replaces local map from flow bag', () => {
		const flow: Record<string, unknown> = {};
		const key = `${EXECUTION_SPEND_KEY_PREFIX}id:r`;
		saveExecutionSpend(flow, key, new Map([['XLM', 42n]]));
		const local = new Map<string, bigint>([['XLM', 1n], ['USDC:G', 9n]]);
		reloadExecutionSpend(flow, key, local);
		expect([...local.entries()]).toEqual([['XLM', 42n]]);
	});
});
