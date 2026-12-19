/**
 * Maximum Amounts is one budget per wallet per top-level run.
 *
 * A sub-workflow that an Agent calls as a tool runs as its own n8n execution
 * with its own flow context. n8n tells that execution which run called it
 * (execution context `parentExecutionId`), so the Signer keys the budget by
 * the calling run and by the wallet key, not by the credential object.
 *
 * Fake n8n contexts and a fake Horizon only; keys are generated in memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { StellarWalletApi } from '../credentials/StellarWalletApi.credentials';
import {
	SHARED_SPEND_IDLE_MS,
	SHARED_SPEND_MAX_RUNS,
	reserveSharedSpend,
	resetSharedSpendStore,
	walletCredentialSpendScopeKey,
} from '../nodes/StellarSigner/executionSpend';

const PASSPHRASE = sdk.Networks.TESTNET;

let sequence = 100;
function payment(source: sdk.Keypair, destination: string, amount: string): string {
	sequence += 1;
	const account = new sdk.Account(source.publicKey(), String(sequence));
	return new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 600 },
	})
		.addOperation(
			sdk.Operation.payment({ destination, asset: sdk.Asset.native(), amount }),
		)
		.build()
		.toXDR();
}

function wallet(source: sdk.Keypair, destination: string, maxXlm = '1') {
	return {
		secretKey: source.secret(),
		horizonUrl: 'https://horizon-testnet.stellar.org',
		networkPassphrase: PASSPHRASE,
		maxAmounts: `XLM=${maxXlm}`,
		allowedDestinations: destination,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	};
}

type Run = {
	/** n8n execution id of this run. */
	executionId?: string;
	/** Execution id of the run that called this one (sub-workflow); omit for a top-level run. */
	parentExecutionId?: string;
	/** n8n gives no execution context at all (older host). */
	noExecutionContext?: boolean;
	/** This execution's own flow context bag (n8n keeps one per execution). */
	flow?: Record<string, unknown>;
	credentialId?: string;
	/** Handlers this execution registered with onExecutionFinish. */
	finish?: Array<() => unknown>;
	/** n8n context without lifecycle hooks (no onExecutionFinish). */
	noFinishHook?: boolean;
};

async function sign(
	walletData: Record<string, unknown>,
	xdr: string,
	run: Run,
): Promise<Record<string, unknown>> {
	const destination = String(walletData.allowedDestinations);
	const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: destination });
	const flow = run.flow ?? {};
	const ctx: Record<string, unknown> = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return xdr;
			if (name === 'submit') return false;
			if (name === 'transactionHash') return '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected ${name}`);
		},
		getCredentials: vi.fn(async () => walletData),
		getNode: () => ({
			name: 'Stellar Signer',
			credentials: run.credentialId
				? { stellarWalletApi: { id: run.credentialId, name: 'Wallet' } }
				: undefined,
		}),
		isToolExecution: () => false,
		continueOnFail: () => true,
		helpers: { httpRequest },
		getContext: (type: string) => {
			if (type !== 'flow') throw new Error(`unexpected context ${type}`);
			return flow;
		},
	};
	if (run.executionId !== undefined) ctx.getExecutionId = () => run.executionId;
	if (!run.noExecutionContext) {
		ctx.getExecutionContext = () => ({
			version: 1,
			establishedAt: 0,
			source: 'manual',
			...(run.parentExecutionId ? { parentExecutionId: run.parentExecutionId } : {}),
		});
	}
	if (!run.noFinishHook) {
		ctx.onExecutionFinish = (handler: () => unknown) => {
			(run.finish ??= []).push(handler);
		};
	}
	const out = await new StellarSignerV1().execute.call(ctx as never);
	return out[0]![0]!.json as Record<string, unknown>;
}

const signed = (json: Record<string, unknown>) =>
	json.refused === false && typeof json.signedXdr === 'string';
const overCap = (json: Record<string, unknown>) =>
	/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/.test(String(json.error ?? ''));
const descriptionOf = (json: Record<string, unknown>) =>
	String(((json.details ?? {}) as Record<string, unknown>).description ?? '');

let ids = 0;
const newId = (label: string) => `${label}-${++ids}`;

beforeEach(() => {
	resetSharedSpendStore();
});
afterEach(() => {
	vi.useRealTimers();
});

describe('Maximum Amounts: one wallet under two credentials shares one budget', () => {
	it('the scope key is the wallet key, not the credential id', () => {
		const g = sdk.Keypair.random().publicKey();
		const a = walletCredentialSpendScopeKey({
			node: { credentials: { stellarWalletApi: { id: 'cred-a' } } },
			walletPublicKey: g,
			networkPassphrase: PASSPHRASE,
		});
		const b = walletCredentialSpendScopeKey({
			node: { credentials: { stellarWalletApi: { id: 'cred-b' } } },
			walletPublicKey: g,
			networkPassphrase: PASSPHRASE,
		});
		expect(a).toBe(b);
		expect(a).not.toMatch(/cred-a|cred-b/);
		expect(a).toContain(g);
	});

	it('a second Sign through another credential for the same wallet is refused over the cap', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const flow = {};
		const executionId = newId('run');
		const first = await sign(w, payment(source, dest, '0.6'), { executionId, flow, credentialId: 'cred-a' });
		const second = await sign(w, payment(source, dest, '0.6'), { executionId, flow, credentialId: 'cred-b' });
		expect(signed(first)).toBe(true);
		expect(overCap(second)).toBe(true);
		expect(second).not.toHaveProperty('signedXdr');
	});

	it('two different wallets keep their own budgets in the same run', async () => {
		const a = sdk.Keypair.random();
		const b = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const flow = {};
		const executionId = newId('run');
		expect(signed(await sign(wallet(a, dest), payment(a, dest, '0.6'), { executionId, flow }))).toBe(true);
		expect(signed(await sign(wallet(b, dest), payment(b, dest, '0.6'), { executionId, flow }))).toBe(true);
	});
});

describe('Maximum Amounts: sub-workflows share the budget of the run that called them', () => {
	it('three tool-called sub-workflow runs of one Agent run: one 0.6 XLM payment signs, two are refused', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('agent-run');
		const results = [];
		for (let call = 0; call < 3; call++) {
			// Each tool call is a new execution with its own, empty flow bag.
			results.push(
				await sign(w, payment(source, dest, '0.6'), {
					executionId: newId('sub'),
					parentExecutionId: root,
					flow: {},
				}),
			);
		}
		expect(results.filter(signed)).toHaveLength(1);
		expect(results.filter(overCap)).toHaveLength(2);
	});

	it('a Sign in the calling run and a Sign in its sub-workflow share one budget', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('root');
		const inRoot = await sign(w, payment(source, dest, '0.6'), { executionId: root, flow: {} });
		const inChild = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: root,
			flow: {},
		});
		expect(signed(inRoot)).toBe(true);
		expect(overCap(inChild)).toBe(true);
	});

	it('another top-level run has its own budget', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const rootA = newId('root');
		const rootB = newId('root');
		const a = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: rootA,
			flow: {},
		});
		const b = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: rootB,
			flow: {},
		});
		expect(signed(a)).toBe(true);
		expect(signed(b)).toBe(true);
	});
});

describe('Maximum Amounts: when the shared budget is released', () => {
	it('a sub-workflow run registers no release; its end does not reset the calling run', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('root');
		const child: Run = { executionId: newId('child'), parentExecutionId: root, flow: {}, finish: [] };
		expect(signed(await sign(w, payment(source, dest, '0.6'), child))).toBe(true);
		expect(child.finish).toEqual([]);
		const next = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: root,
			flow: {},
		});
		expect(overCap(next)).toBe(true);
	});

	it('the top-level run releases its budget when it ends, and a second release is harmless', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const rootRun: Run = { executionId: newId('root'), flow: {}, finish: [] };
		expect(signed(await sign(w, payment(source, dest, '0.6'), rootRun))).toBe(true);
		expect(signed(await sign(w, payment(source, dest, '0.3'), rootRun))).toBe(true);
		// One release handler for the run, however many Sign calls it made.
		expect(rootRun.finish).toHaveLength(1);
		const childBefore = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: rootRun.executionId,
			flow: {},
		});
		expect(overCap(childBefore)).toBe(true);
		await rootRun.finish![0]!();
		await rootRun.finish![0]!();
		// The entry is gone from memory: a late sub-workflow of that run starts from its own flow bag.
		const childAfter = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: rootRun.executionId,
			flow: {},
		});
		expect(signed(childAfter)).toBe(true);
	});

	it('an entry nobody released is removed after the idle time, and not before', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('root');
		const child = () => ({ executionId: newId('child'), parentExecutionId: root, flow: {} });
		expect(signed(await sign(w, payment(source, dest, '0.6'), child()))).toBe(true);
		// Used again before the idle time ends: still live, still counts.
		vi.setSystemTime(Date.now() + SHARED_SPEND_IDLE_MS - 60_000);
		expect(overCap(await sign(w, payment(source, dest, '0.6'), child()))).toBe(true);
		vi.setSystemTime(Date.now() + SHARED_SPEND_IDLE_MS - 60_000);
		expect(overCap(await sign(w, payment(source, dest, '0.6'), child()))).toBe(true);
		// Not used for longer than the idle time: removed.
		vi.setSystemTime(Date.now() + SHARED_SPEND_IDLE_MS + 60_000);
		expect(signed(await sign(w, payment(source, dest, '0.6'), child()))).toBe(true);
	});

	it('without lifecycle hooks the top-level run still shares its budget and relies on the idle time', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('root');
		expect(
			signed(await sign(w, payment(source, dest, '0.6'), { executionId: root, flow: {}, noFinishHook: true })),
		).toBe(true);
		const child = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: root,
			flow: {},
			noFinishHook: true,
		});
		expect(overCap(child)).toBe(true);
	});
});

describe('Maximum Amounts: a full shared record refuses instead of forgetting a budget', () => {
	it('a Sign for a new run is refused when the record is full; live totals stay', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const live = newId('live-root');
		expect(
			signed(
				await sign(w, payment(source, dest, '0.6'), {
					executionId: newId('child'),
					parentExecutionId: live,
					flow: {},
				}),
			),
		).toBe(true);
		let filled = 1;
		while (filled < SHARED_SPEND_MAX_RUNS) {
			expect(reserveSharedSpend(`filler-${filled}`, 'G-filler')).toBe(true);
			filled += 1;
		}
		expect(reserveSharedSpend('one-more', 'G-filler')).toBe(false);

		const refused = await sign(w, payment(source, dest, '0.1'), {
			executionId: newId('child'),
			parentExecutionId: newId('new-root'),
			flow: {},
		});
		expect(refused).not.toHaveProperty('signedXdr');
		expect(String(refused.error ?? '')).toMatch(/budget record is full/i);

		// The live run keeps its total: no entry was removed to make room.
		const again = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: live,
			flow: {},
		});
		expect(overCap(again)).toBe(true);
	});
});

describe('Maximum Amounts: a resumed execution keeps its own spend', () => {
	it('an empty shared record (new process) and a flow bag holding 0.6 of 1 XLM: 0.6 more is refused', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const executionId = newId('resumed');
		const flow: Record<string, unknown> = {};
		expect(signed(await sign(w, payment(source, dest, '0.6'), { executionId, flow }))).toBe(true);
		resetSharedSpendStore();
		const after = await sign(w, payment(source, dest, '0.6'), { executionId, flow });
		expect(overCap(after)).toBe(true);
	});

	it('spend saved by an earlier version under the credential id is read once', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const legacyKey = 'stellarSpendByAsset:id:cred-old';
		const flow: Record<string, unknown> = { [legacyKey]: { XLM: '6000000' } };
		const executionId = newId('resumed');
		const refused = await sign(w, payment(source, dest, '0.6'), {
			executionId,
			flow,
			credentialId: 'cred-old',
		});
		expect(overCap(refused)).toBe(true);
		const ok = await sign(w, payment(source, dest, '0.3'), { executionId, flow, credentialId: 'cred-old' });
		expect(signed(ok)).toBe(true);
		const key = walletCredentialSpendScopeKey({
			walletPublicKey: source.publicKey(),
			networkPassphrase: PASSPHRASE,
		});
		expect(flow[key]).toEqual({ XLM: '9000000' });
		expect(flow).not.toHaveProperty(legacyKey);
	});
});

describe('Maximum Amounts: where n8n does not say which run called the Signer', () => {
	it('each execution keeps its own budget, and the refusal says sub-workflows are separate here', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const flow = {};
		const executionId = newId('old-host');
		expect(
			signed(await sign(w, payment(source, dest, '0.6'), { executionId, flow, noExecutionContext: true })),
		).toBe(true);
		const second = await sign(w, payment(source, dest, '0.6'), {
			executionId,
			flow,
			noExecutionContext: true,
		});
		expect(overCap(second)).toBe(true);
		expect(descriptionOf(second)).toMatch(
			/cannot see which run called it.*sub-workflow.*own budget/i,
		);
		// Another execution on that host is not linked to this one.
		const other = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('old-host'),
			flow: {},
			noExecutionContext: true,
		});
		expect(signed(other)).toBe(true);
	});
});

describe('Maximum Amounts: the texts say what shares the budget', () => {
	it('the over-total refusal names loops, tool calls and sub-workflows, and does not suggest splitting', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const root = newId('root');
		await sign(w, payment(source, dest, '0.6'), { executionId: root, flow: {} });
		const refused = await sign(w, payment(source, dest, '0.6'), {
			executionId: newId('child'),
			parentExecutionId: root,
			flow: {},
		});
		const text = descriptionOf(refused);
		expect(text).toMatch(/top-level run/i);
		expect(text).toMatch(/Loop/);
		expect(text).toMatch(/Agent tool call/i);
		expect(text).toMatch(/sub-workflow/i);
		expect(text).toMatch(/this wallet/i);
		expect(text).not.toMatch(/split/i);
		expect(text).not.toMatch(/cannot see which run called it/i);
	});

	it('the single-payment refusal names the same scope', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const w = wallet(source, dest, '1');
		const refused = await sign(w, payment(source, dest, '1.5'), { executionId: newId('root'), flow: {} });
		const text = descriptionOf(refused);
		expect(text).toMatch(/top-level run/i);
		expect(text).toMatch(/sub-workflow/i);
		expect(text).not.toMatch(/split/i);
	});

	it('the Maximum Amounts field text says sub-workflows and other credentials for the wallet share the budget', () => {
		const field = new StellarWalletApi().properties.find((p) => p.name === 'maxAmounts');
		const text = String(field?.description ?? '');
		expect(text).toMatch(/top-level run/i);
		expect(text).toMatch(/sub-workflow/i);
		expect(text).toMatch(/Agent tool call/i);
		expect(text).toMatch(/same wallet/i);
		expect(text).not.toMatch(/per workflow execution|one workflow execution/i);
	});
});
