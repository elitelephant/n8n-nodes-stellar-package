/**
 * Signer credentials per operation.
 *
 * Which credential the editor and Publish ask for is computed here with
 * n8n-workflow's own `getNodeParameters` and `displayParameter`, over the
 * parameters as n8n resolves them (defaults filled in) and over the
 * parameters as a saved workflow stores them (defaults left out), including
 * the shapes 0.0.4 saved. The runs use a fake n8n context and a scripted
 * Horizon: Sign, Sign with Submit to Horizon on, and Sign and Submit use only
 * the wallet credential; Submit uses only the API credential.
 *
 * Keys are generated in memory per test and never stored.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';
import type {
	INodeCredentialDescription,
	INodeParameters,
	INodeProperties,
	INodeTypeDescription,
} from 'n8n-workflow';
import { displayParameter, getNodeParameters } from 'n8n-workflow';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import perOperation from './fixtures/signerCredentialsPerOperation.json';
import { TESTNET, scriptedHorizon } from './helpers/scriptedHorizon';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

type Operation = 'sign' | 'signAndSubmit' | 'submit';

const NODE = { typeVersion: 1 };
const expectedFor = (operation: Operation): string[] => [...perOperation.operations[operation]].sort();

function description(): INodeTypeDescription {
	return new StellarSignerV1().description;
}

/** Parameters as n8n resolves them before the editor, Publish or a run reads them. */
function resolved(desc: INodeTypeDescription, saved: INodeParameters): INodeParameters {
	return getNodeParameters(desc.properties, saved, true, false, NODE, desc) ?? {};
}

/** Credentials n8n requires for these parameters: required and shown by their display options. */
function requiredCredentials(desc: INodeTypeDescription, parameters: INodeParameters): string[] {
	return (desc.credentials ?? [])
		.filter((c) => c.required === true && displayParameter(parameters, c, NODE, desc))
		.map((c) => c.name)
		.sort();
}

type SavedCase = {
	label: string;
	saved: INodeParameters;
	operation: Operation;
	/** Credentials a saved 0.0.4 node holds (the ones 0.0.4 asked for). */
	held?: string[];
};

const SAVED: SavedCase[] = [
	{ label: 'a new Signer node (nothing set: Submit by default)', saved: {}, operation: 'submit' },
	{ label: 'Sign', saved: { resource: 'transaction', operation: 'sign' }, operation: 'sign' },
	{
		label: 'Sign with Submit to Horizon on',
		saved: { resource: 'transaction', operation: 'sign', submit: true },
		operation: 'sign',
	},
	{
		label: 'Sign and Submit',
		saved: { resource: 'transaction', operation: 'signAndSubmit' },
		operation: 'signAndSubmit',
	},
	{ label: 'Submit', saved: { resource: 'transaction', operation: 'submit' }, operation: 'submit' },
	{
		label: 'Sign saved by 0.0.4 (wallet credential only)',
		saved: { operation: 'sign', transactionXdr: '={{ $json.transactionXdr }}' },
		operation: 'sign',
		held: ['stellarWalletApi'],
	},
	{
		label: 'Sign with Submit to Horizon on, saved by 0.0.4 (wallet credential only)',
		saved: { operation: 'sign', transactionXdr: '={{ $json.transactionXdr }}', submit: true },
		operation: 'sign',
		held: ['stellarWalletApi'],
	},
	{
		label: 'Submit saved by 0.0.4 with the operation stored (API credential only)',
		saved: { operation: 'submit', transactionXdr: '={{ $json.signedXdr }}' },
		operation: 'submit',
		held: ['stellarApi'],
	},
	{
		label: 'Submit saved by the 0.0.4 editor, default operation not stored (API credential only)',
		saved: { transactionXdr: '={{ $json.signedXdr }}' },
		operation: 'submit',
		held: ['stellarApi'],
	},
];

describe('Signer credentials per operation: what the editor and Publish ask for', () => {
	it.each(SAVED)('$label asks for exactly the credential its operation uses', ({ saved, operation }) => {
		const desc = description();
		expect(requiredCredentials(desc, resolved(desc, saved))).toEqual(expectedFor(operation));
	});

	it.each(SAVED)(
		'$label, read as stored, never asks for the other operation’s credential',
		({ saved, operation }) => {
			const desc = description();
			const extra = requiredCredentials(desc, saved).filter((n) => !expectedFor(operation).includes(n));
			expect(extra).toEqual([]);
		},
	);

	it.each(SAVED.filter((c) => c.held))(
		'$label already holds everything the updated node asks for',
		({ saved, held }) => {
			const desc = description();
			const missing = [
				...requiredCredentials(desc, resolved(desc, saved)),
				...requiredCredentials(desc, saved),
			].filter((n) => !held!.includes(n));
			expect(missing).toEqual([]);
		},
	);

	it('every declared credential is required for some operation and only for its own', () => {
		const desc = description();
		const declared = (desc.credentials ?? []).map((c) => c.name).sort();
		expect(declared).toEqual(['stellarApi', 'stellarWalletApi']);
		for (const operation of ['sign', 'signAndSubmit', 'submit'] as const) {
			const parameters = resolved(desc, { resource: 'transaction', operation });
			expect(requiredCredentials(desc, parameters), operation).toEqual(expectedFor(operation));
		}
	});

	it('Operation stays shown for every operation', () => {
		const desc = description();
		const operationProperty = desc.properties.find((p) => p.name === 'operation')!;
		for (const operation of ['sign', 'signAndSubmit', 'submit'] as const) {
			const parameters = resolved(desc, { resource: 'transaction', operation });
			expect(displayParameter(parameters, operationProperty, NODE, desc), operation).toBe(true);
		}
	});
});

/**
 * n8n's editor picks a "main authentication field": a property named
 * `authentication`, or else a property with options whose every option value
 * appears in some credential's `displayOptions.show` under that property's
 * own name. It hides that field behind the credential picker and writes the
 * picked credential's value back into it. Rule as read in the editor bundles
 * of n8n 2.50.9 and 3.5.5; the write-back is inferred from that code.
 */
function editorAuthenticationField(desc: INodeTypeDescription): string | null {
	const credentials = desc.credentials ?? [];
	const tiedNames = new Set(credentials.flatMap((c) => Object.keys(c.displayOptions?.show ?? {})));
	const tied = desc.properties.filter((p) => tiedNames.has(p.name));
	const named = tied.find(
		(p) => p.name === 'authentication' && !p.options?.some((o) => 'value' in o && o.value === 'none'),
	);
	if (named) return named.name;
	const values: Record<string, string[]> = {};
	for (const c of credentials) {
		for (const [name, list] of Object.entries(c.displayOptions?.show ?? {})) {
			values[name] = (values[name] ?? []).concat(
				((list as unknown[]) ?? []).map((v) => (v ? String(v) : '')),
			);
		}
	}
	const alternative = tied.find(
		(p: INodeProperties) =>
			(p.options?.length ?? 0) > 0 &&
			p.options!.every(
				(o) => !('value' in o) || typeof o.value !== 'string' || values[p.name]!.includes(o.value),
			),
	);
	return alternative?.name ?? null;
}

describe('Signer editor: Operation is not taken for an authentication selector', () => {
	it('no Signer property looks like the editor’s authentication selector', () => {
		expect(editorAuthenticationField(description())).toBeNull();
	});

	it('the same rule flags credentials tied to Operation by name (the shape that hid Operation in 0.0.4)', () => {
		const desc = description();
		const tiedToOperation: INodeCredentialDescription[] = [
			{ name: 'stellarWalletApi', required: true, displayOptions: { show: { operation: ['sign', 'signAndSubmit'] } } },
			{ name: 'stellarApi', required: true, displayOptions: { show: { operation: ['submit'] } } },
		];
		expect(editorAuthenticationField({ ...desc, credentials: tiedToOperation })).toBe('operation');
	});
});

/**
 * The community scanner's single-credential-per-node rule: two credentials on
 * one node pass only when, for each pair, one property of their
 * `displayOptions.show` has literal values with nothing in common.
 */
function mutuallyExclusive(
	left: INodeCredentialDescription,
	right: INodeCredentialDescription,
	desc: INodeTypeDescription,
): boolean {
	const multiOptions = new Set(desc.properties.filter((p) => p.type === 'multiOptions').map((p) => p.name));
	const l = left.displayOptions?.show ?? {};
	const r = right.displayOptions?.show ?? {};
	return Object.entries(l).some(([name, leftValues]) => {
		const rightValues = r[name];
		if (multiOptions.has(name) || !Array.isArray(leftValues) || !Array.isArray(rightValues)) return false;
		const literal = (v: unknown) => ['string', 'number', 'boolean'].includes(typeof v);
		if (!leftValues.every(literal) || !rightValues.every(literal)) return false;
		return leftValues.every((a) => rightValues.every((b) => a !== b));
	});
}

describe('Signer credentials: one credential at a time for the community scanner', () => {
	it('each pair of credentials is shown for disjoint literal values of one property', () => {
		const desc = description();
		const credentials = desc.credentials ?? [];
		for (let i = 0; i < credentials.length; i++) {
			for (let j = i + 1; j < credentials.length; j++) {
				expect(
					mutuallyExclusive(credentials[i]!, credentials[j]!, desc),
					`${credentials[i]!.name} / ${credentials[j]!.name}`,
				).toBe(true);
			}
		}
	});
});

/** A context where only the named credentials are set on the node; the spy records every request. */
function onlyCredentials(set: Record<string, Record<string, unknown>>) {
	return vi.fn(async (name: string) => {
		if (Object.prototype.hasOwnProperty.call(set, name)) return set[name];
		throw new Error(`Node does not have any credentials set for "${name}"`);
	});
}

function requestsFor(spy: ReturnType<typeof onlyCredentials>, name: string): number {
	return spy.mock.calls.filter((c) => c[0] === name).length;
}

const WALLET_HORIZON = 'https://wallet-horizon.example.test';

describe('Signer runs with the one credential its operation uses', () => {
	it('signs with Submit off when only the wallet credential is set, and sends nothing to Horizon', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const built = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 3000,
		});
		const http = scriptedHorizon({ passphrase: TESTNET, accounts: [destination] });
		const wallet = walletCredential(source, destination);
		const getCredentials = onlyCredentials({ stellarWalletApi: wallet });
		const ctx = {
			...signerContext({
				operation: 'sign',
				wallet,
				items: [{ xdr: built.xdr }],
				httpRequest: http,
				parameters: { submit: false },
			}),
			getCredentials,
		};

		const out = await new StellarSignerV1().execute.call(ctx as never);

		expect(typeof (out[0]![0]!.json as { signedXdr?: unknown }).signedXdr).toBe('string');
		expect(http.posts().length).toBe(0);
		expect(requestsFor(getCredentials, 'stellarApi')).toBe(0);
	});

	it.each([
		{ label: 'Sign with Submit to Horizon on', operation: 'sign' as const, parameters: { submit: true } },
		{ label: 'Sign and Submit', operation: 'signAndSubmit' as const, parameters: {} },
	])(
		'$label signs and submits once with only the wallet credential, through the wallet Horizon URL',
		async ({ operation, parameters }) => {
			const source = sdk.Keypair.random();
			const destination = sdk.Keypair.random().publicKey();
			const built = unsignedPayment({
				source,
				destination,
				maxTime: Math.floor(Date.now() / 1000) + 3000,
			});
			const http = scriptedHorizon({
				passphrase: TESTNET,
				accounts: [destination],
				submits: [{ statusCode: 200, body: { successful: true, hash: built.hash, ledger: 7 } }],
			});
			const wallet = { ...walletCredential(source, destination), horizonUrl: WALLET_HORIZON };
			const getCredentials = onlyCredentials({ stellarWalletApi: wallet });
			const ctx = {
				...signerContext({ operation, wallet, items: [{ xdr: built.xdr }], httpRequest: http, parameters }),
				getCredentials,
			};

			const out = await new StellarSignerV1().execute.call(ctx as never);

			const json = out[0]![0]!.json as { signedXdr?: unknown; hash?: unknown };
			expect(typeof json.signedXdr).toBe('string');
			expect(json.hash).toBe(built.hash);
			expect(http.posts().length).toBe(1);
			expect(http.posts()[0]!.url.startsWith(WALLET_HORIZON)).toBe(true);
			expect(requestsFor(getCredentials, 'stellarApi')).toBe(0);
		},
	);

	it('Submit runs with only the API credential and never asks for the wallet', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const tx = new sdk.TransactionBuilder(new sdk.Account(source.publicKey(), '9'), {
			fee: '100',
			networkPassphrase: TESTNET,
			timebounds: { minTime: 0, maxTime: Math.floor(Date.now() / 1000) + 3000 },
		})
			.addOperation(sdk.Operation.payment({ destination, asset: sdk.Asset.native(), amount: '1' }))
			.build();
		tx.sign(source);
		const hash = Buffer.from(tx.hash()).toString('hex');
		const http = scriptedHorizon({
			passphrase: TESTNET,
			accounts: [destination],
			submits: [{ statusCode: 200, body: { successful: true, hash, ledger: 7 } }],
		});
		const getCredentials = onlyCredentials({
			stellarApi: { horizonUrl: 'https://horizon-testnet.stellar.org', networkPassphrase: TESTNET },
		});
		const ctx = {
			...signerContext({ operation: 'submit', wallet: {}, items: [{ xdr: tx.toXDR() }], httpRequest: http }),
			getCredentials,
		};

		const out = await new StellarSignerV1().execute.call(ctx as never);

		expect(JSON.stringify(out[0]![0]!.json)).toContain(hash);
		expect(http.posts().length).toBe(1);
		expect(requestsFor(getCredentials, 'stellarWalletApi')).toBe(0);
	});

	it('Submit without the API credential refuses, sends nothing, and names the Stellar API credential', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const built = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 3000,
		});
		const http = scriptedHorizon({
			passphrase: TESTNET,
			submits: [{ statusCode: 200, body: { successful: true, hash: built.hash, ledger: 7 } }],
		});
		const wallet = walletCredential(source, destination);
		const getCredentials = onlyCredentials({ stellarWalletApi: wallet });
		const ctx = {
			...signerContext({ operation: 'submit', wallet, items: [{ xdr: built.xdr }], httpRequest: http }),
			getCredentials,
		};

		await expect(new StellarSignerV1().execute.call(ctx as never)).rejects.toThrow(/Stellar API credential/);
		expect(http.log.length).toBe(0);
		expect(requestsFor(getCredentials, 'stellarWalletApi')).toBe(0);
	});
});
