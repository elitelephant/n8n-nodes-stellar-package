/**
 * CI checks: Signer Sign refuse without complete policy + tool signal + sanitized execution fixture.
 * Loads dist after build (same pattern as policyParse / buildPayment).
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	StellarSigner,
	policyFieldsFromWalletCredential,
} = require(join(root, 'dist/nodes/StellarSigner/StellarSigner.node.js')) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const { WHY, evaluatePolicyGuard } = require(join(
	root,
	'dist/nodes/StellarSigner/policyGuard.js',
)) as typeof import('../nodes/StellarSigner/policyGuard');

const { isToolExecutionSignal } = require(join(
	root,
	'dist/nodes/StellarSigner/toolSignal.js',
)) as typeof import('../nodes/StellarSigner/toolSignal');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const fixturePath = join(
	dirname(fileURLToPath(import.meta.url)),
	'fixtures/signer-refuse-execution.json',
);

/** Runtime-only seed — never hardcode in source. */
function fixtureSecret(): string {
	return sdk.Keypair.random().secret();
}

type MockOpts = {
	operation: 'sign' | 'submit';
	wallet?: Record<string, unknown>;
	stellarApi?: Record<string, unknown>;
	nodeName?: string;
	rewireOutputLogTo?: unknown;
	isToolExecution?: boolean | (() => boolean);
	continueOnFail?: boolean;
	transactionXdr?: string;
	includeRewireField?: boolean;
};

function createExecuteMock(opts: MockOpts) {
	const node: { name: string; rewireOutputLogTo?: unknown } = {
		name: opts.nodeName ?? 'Stellar Signer',
	};
	if (opts.includeRewireField !== false && opts.rewireOutputLogTo !== undefined) {
		node.rewireOutputLogTo = opts.rewireOutputLogTo;
	} else if (opts.includeRewireField === true) {
		node.rewireOutputLogTo = opts.rewireOutputLogTo;
	}

	const getCredentials = vi.fn(async (name: string) => {
		if (name === 'stellarWalletApi') {
			if (!opts.wallet) throw new Error('unexpected stellarWalletApi');
			return opts.wallet;
		}
		if (name === 'stellarApi') {
			if (!opts.stellarApi) throw new Error('unexpected stellarApi');
			return opts.stellarApi;
		}
		throw new Error(`unknown credential ${name}`);
	});

	const ctx = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name: string, _itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return opts.operation;
			if (name === 'transactionXdr') return opts.transactionXdr ?? 'AAAA-fixture-xdr';
			if (name === 'transactionHash') return '';
			if (name === 'submit') return false;
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials,
		getNode: () => node,
		isToolExecution:
			typeof opts.isToolExecution === 'function'
				? opts.isToolExecution
				: opts.isToolExecution === undefined
					? undefined
					: () => opts.isToolExecution === true,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: {
			httpRequest: vi.fn(async () => {
				throw new Error('httpRequest must not run on Sign refuse path');
			}),
		},
	};

	return { ctx, getCredentials, node };
}

describe('toolSignal composite', () => {
	it('is true for isToolExecution()', () => {
		expect(isToolExecutionSignal({ isToolExecution: () => true })).toBe(true);
	});

	it('is true when node name ends with Tool', () => {
		expect(
			isToolExecutionSignal({
				isToolExecution: () => false,
				getNode: () => ({ name: 'Stellar Signer Tool' }),
			}),
		).toBe(true);
	});

	it('is true when rewireOutputLogTo === ai_tool', () => {
		expect(
			isToolExecutionSignal({
				isToolExecution: () => false,
				getNode: () => ({ name: 'Stellar Signer', rewireOutputLogTo: 'ai_tool' }),
			}),
		).toBe(true);
	});

	it('is false on a plain human node without probes', () => {
		expect(
			isToolExecutionSignal({
				isToolExecution: () => false,
				getNode: () => ({ name: 'Stellar Signer' }),
			}),
		).toBe(false);
	});

	it('survives a throwing isToolExecution probe', () => {
		expect(
			isToolExecutionSignal({
				isToolExecution: () => {
					throw new Error('probe boom');
				},
				getNode: () => ({ name: 'Stellar Signer Tool' }),
			}),
		).toBe(true);
	});
});

describe('Signer Sign refuse (incomplete policy)', () => {
	it('refuses on human path when policy empty — stable why, no secret leak', async () => {
		const secretKey = fixtureSecret();
		const { ctx, getCredentials } = createExecuteMock({
			operation: 'sign',
			nodeName: 'Stellar Signer',
			isToolExecution: false,
			wallet: {
				secretKey,
				maxAmounts: '',
				allowedDestinations: '',
				allowedOperations: '',
				allowedAssets: '',
				maxFee: 0,
				allowMessageSigning: false,
			},
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			// Dist loads CJS NodeOperationError; vitest ESM import is a different class identity.
			expect(err).toMatchObject({ name: 'NodeOperationError', message: WHY.incompletePolicy });
			const message = err instanceof Error ? err.message : String(err);
			expect(message).not.toContain(secretKey);
			expect(message).toBe(WHY.incompletePolicy);
			return true;
		});

		expect(getCredentials).toHaveBeenCalledWith('stellarWalletApi');
		expect(getCredentials).not.toHaveBeenCalledWith('stellarApi');
	});

	it('SOW §6 as-a-tool check: name ends with Tool → same refuse why', async () => {
		const secretKey = fixtureSecret();
		const { ctx } = createExecuteMock({
			operation: 'sign',
			nodeName: 'Stellar Signer Tool',
			isToolExecution: false,
			wallet: {
				secretKey,
				maxAmounts: '',
				allowedDestinations: '',
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 0,
				allowMessageSigning: false,
			},
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toMatchObject({
			message: WHY.incompletePolicy,
		});
	});

	it('refuses with specific why when only destinations are missing', async () => {
		const secretKey = fixtureSecret();
		const { ctx } = createExecuteMock({
			operation: 'sign',
			wallet: {
				secretKey,
				maxAmounts: 'XLM=10',
				allowedDestinations: '',
				maxFee: 1000,
				allowMessageSigning: false,
			},
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toMatchObject({
			message: WHY.missingAllowedDestinations,
		});
	});

	it('refuses with specific why when only Maximum Fee is missing or zero', async () => {
		const secretKey = fixtureSecret();
		const dest = sdk.Keypair.random().publicKey();
		const { ctx } = createExecuteMock({
			operation: 'sign',
			wallet: {
				secretKey,
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				maxFee: 0,
				allowMessageSigning: false,
			},
		});

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toMatchObject({
			message: WHY.missingMaxFee,
		});
	});

	it('with policy present but invalid XDR fails without leaking secret (signing path live)', async () => {
		const secretKey = fixtureSecret();
		const dest = sdk.Keypair.random().publicKey();
		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const url = String(opts.url ?? '');
			const method = String(opts.method ?? 'GET').toUpperCase();
			if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
				return { network_passphrase: sdk.Networks.TESTNET };
			}
			throw new Error(`unexpected http ${method} ${url}`);
		});
		const { ctx, getCredentials } = createExecuteMock({
			operation: 'sign',
			wallet: {
				secretKey,
				maxAmounts: 'XLM=10',
				allowedDestinations: dest,
				allowedOperations: 'payment',
				allowedAssets: 'XLM',
				maxFee: 1000,
				allowMessageSigning: false,
				networkPassphrase: sdk.Networks.TESTNET,
				horizonUrl: 'https://horizon-testnet.stellar.org',
			},
			transactionXdr: 'AAAA-not-valid-xdr',
		});
		(ctx.helpers as { httpRequest: unknown }).httpRequest = httpRequest;

		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toSatisfy((err: unknown) => {
			const message = err instanceof Error ? err.message : String(err);
			expect(message).toMatch(/could not be decoded|Transaction XDR/i);
			expect(message).not.toContain(secretKey);
			expect(message).not.toBe(WHY.incompletePolicy);
			return true;
		});
		expect(getCredentials).toHaveBeenCalledWith('stellarWalletApi');
		expect(httpRequest).toHaveBeenCalled();
	});

	it('continueOnFail on refuse returns sanitized error json without secret', async () => {
		const secretKey = fixtureSecret();
		const { ctx } = createExecuteMock({
			operation: 'sign',
			continueOnFail: true,
			wallet: {
				secretKey,
				maxAmounts: '',
				allowedDestinations: '',
				allowMessageSigning: false,
			},
		});

		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json;
		expect(json).toMatchObject({
			error: WHY.incompletePolicy,
			details: expect.objectContaining({ refused: true }),
		});
		expect(JSON.stringify(json)).not.toContain(secretKey);
	});

	it('policyFieldsFromWalletCredential never copies secretKey', () => {
		const secretKey = fixtureSecret();
		const fields = policyFieldsFromWalletCredential({
			secretKey,
			maxAmounts: '',
			allowedDestinations: '',
		});
		expect(fields).not.toHaveProperty('secretKey');
		expect(JSON.stringify(fields)).not.toContain(secretKey);
		expect(evaluatePolicyGuard({ fields }).refuse).toBe(true);
		expect(evaluatePolicyGuard({ fields }).why).toBe(WHY.incompletePolicy);
	});
});

describe('sanitized execution fixture (SOW §6)', () => {
	it('matches product why and contains no secret-shaped values', () => {
		const raw = readFileSync(fixturePath, 'utf8');
		const fixture = JSON.parse(raw) as {
			check: { expectWhy: string; secretsPresent: boolean; toolSignal: string };
			execution: { data: { resultData: { error: { message: string } } } };
		};

		expect(fixture.check.secretsPresent).toBe(false);
		expect(fixture.check.expectWhy).toBe(WHY.incompletePolicy);
		expect(fixture.execution.data.resultData.error.message).toBe(WHY.incompletePolicy);
		expect(fixture.check.toolSignal).toMatch(/Tool/);

		expect(raw).not.toMatch(/\bS[A-Z0-9]{55}\b/);
		expect(raw.toLowerCase()).not.toContain('secretkey');
		expect(raw).not.toContain('BEGIN');
	});
});

describe('Signer description (wire surface)', () => {
	it('exposes Sign, Sign and Submit, Submit; wallet on Sign paths only', () => {
		const node = new StellarSigner();
		const ops = node.description.properties.find((p) => p.name === 'operation');
		expect(ops?.options?.map((o: { value: string }) => o.value)).toEqual([
			'sign',
			'signAndSubmit',
			'submit',
		]);
		const creds = node.description.credentials ?? [];
		const wallet = creds.find((c) => c.name === 'stellarWalletApi');
		const api = creds.find((c) => c.name === 'stellarApi');
		expect(wallet?.displayOptions?.show?.operation).toEqual(['sign', 'signAndSubmit']);
		expect(api?.displayOptions?.show?.operation).toEqual(['submit']);
		expect(node.description.usableAsTool).toBe(true);
	});
});
