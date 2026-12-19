/**
 * A failure before the per-item loop under Continue On Fail: a missing or deleted
 * credential, a wrong network passphrase, an unreachable Horizon, an invalid Signer
 * Operation, or a parameter read that fails. Each used to leave `execute()` as a
 * throw, which n8n answers by passing the input items through the Success output
 * (green execution, nothing paid). Now each input item gets one error item shaped
 * for n8n's error output, and Stop mode keeps throwing the same error.
 *
 * The fake context does not run n8n's executor: "a throw means pass-through" comes
 * from runs on n8n 2.50.9 and 3.5.5, not from these tests. These tests check that
 * `execute()` returns one error item per input item and that Stop mode still throws.
 */
import * as sdk from '@stellar/stellar-sdk/base';
import { describe, expect, it } from 'vitest';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { TESTNET, PUBLIC, scriptedHorizon } from './helpers/scriptedHorizon';
import { unsignedPayment, walletCredential } from './helpers/signerContext';

const ERROR_ITEM_KEYS = ['error', 'message', 'details'];
const HORIZON_URL = 'https://horizon-testnet.stellar.org';
const MISSING = (name: string) => `Node does not have any credentials set for "${name}"`;

type Item = { json: Record<string, unknown>; pairedItem?: { item: number } };

function expectErrorItems(out: Item[][], count: number, label: string): Item[] {
	const items = out[0] ?? [];
	expect(items.length, `${label}: item count`).toBe(count);
	items.forEach((item, i) => {
		const extra = Object.keys(item.json).filter((k) => !ERROR_ITEM_KEYS.includes(k));
		expect(extra, `${label}: item ${i} has non-error keys ${extra.join(',')}`).toEqual([]);
		expect(typeof item.json.error, `${label}: item ${i} error text`).toBe('string');
		expect(item.pairedItem, `${label}: item ${i} pairedItem`).toEqual({ item: i });
	});
	return items;
}

function stellarCtx(opts: {
	credentials?: () => Promise<Record<string, unknown>>;
	http: ReturnType<typeof scriptedHorizon>;
	items: number;
	account: string;
	operation?: string | ((itemIndex: number) => string);
	continueOnFail?: boolean;
	typeVersion?: number;
}) {
	return {
		getInputData: () => Array.from({ length: opts.items }, () => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') {
				const op = opts.operation ?? 'getAccount';
				return typeof op === 'function' ? op(itemIndex) : op;
			}
			if (name === 'accountId') return opts.account;
			if (name === 'simplify') return true;
			if (name === 'transactionHash') return 'a'.repeat(64);
			if (name === 'amount') return '10';
			if (name === 'assetCode') return 'XLM';
			if (fallback !== undefined) return fallback;
			return '';
		},
		getCredentials:
			opts.credentials ??
			(async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: TESTNET })),
		getNode: () => ({ name: 'Stellar', typeVersion: opts.typeVersion ?? 2 }),
		continueOnFail: () => opts.continueOnFail ?? true,
		helpers: { httpRequest: opts.http },
	};
}

const account = () => sdk.Keypair.random().publicKey();

describe('Stellar node: failure before the loop under Continue On Fail', () => {
	for (const operation of ['getAccount', 'getTransaction', 'checkPaid']) {
		it(`wrong network passphrase gives one error item per input item (${operation})`, async () => {
			const acct = account();
			// credential says Public, Horizon says Testnet
			const http = scriptedHorizon({ passphrase: TESTNET, accounts: [acct] });
			const ctx = stellarCtx({
				credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: PUBLIC }),
				http,
				items: 3,
				account: acct,
				operation,
			});
			const out = await new StellarV1().execute.call(ctx as never);
			const items = expectErrorItems(out as Item[][], 3, 'wrong passphrase');
			const details = items[0].json.details as { kind?: string };
			expect(details.kind).toBe('network_mismatch');
		});
	}

	it('unreachable Horizon gives one error item per input item', async () => {
		const acct = account();
		const http = scriptedHorizon({ passphrase: TESTNET, unreachable: true });
		const ctx = stellarCtx({ http, items: 2, account: acct });
		const out = await new StellarV1().execute.call(ctx as never);
		const items = expectErrorItems(out as Item[][], 2, 'unreachable');
		expect(typeof (items[0].json.details as { kind?: unknown }).kind).toBe('string');
	});

	it('a missing credential gives one error item per input item', async () => {
		const ctx = stellarCtx({
			credentials: async () => {
				throw new Error(MISSING('stellarApi'));
			},
			http: scriptedHorizon({ passphrase: TESTNET }),
			items: 2,
			account: account(),
		});
		const out = await new StellarV1().execute.call(ctx as never);
		const items = expectErrorItems(out as Item[][], 2, 'missing credential');
		expect(String(items[0].json.error)).toContain(MISSING('stellarApi'));
	});

	it('typeVersion 1 also gives error items for a wrong network passphrase', async () => {
		const acct = account();
		const ctx = stellarCtx({
			credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: PUBLIC }),
			http: scriptedHorizon({ passphrase: TESTNET, accounts: [acct] }),
			items: 2,
			account: acct,
			typeVersion: 1,
		});
		const out = await new StellarV1().execute.call(ctx as never);
		expectErrorItems(out as Item[][], 2, 'typeVersion 1');
	});

	it('an Operation read that fails on one item gives that item an error item and keeps the others', async () => {
		const acct = account();
		const ctx = stellarCtx({
			http: scriptedHorizon({ passphrase: TESTNET, accounts: [acct] }),
			items: 2,
			account: acct,
			operation: (i) => {
				if (i === 1) throw new Error('Could not resolve the Operation expression');
				return 'getAccount';
			},
		});
		const out = (await new StellarV1().execute.call(ctx as never)) as Item[][];
		const items = out[0];
		expect(items.length).toBe(2);
		expect(items[0].json.error).toBeUndefined();
		expect(items[0].pairedItem).toEqual({ item: 0 });
		expect(items[1].pairedItem).toEqual({ item: 1 });
		expect(Object.keys(items[1].json).filter((k) => !ERROR_ITEM_KEYS.includes(k))).toEqual([]);
		expect(String(items[1].json.error)).toContain('Operation expression');
	});

	it('zero input items under Continue returns an empty output and does not throw', async () => {
		const ctx = stellarCtx({
			credentials: async () => {
				throw new Error(MISSING('stellarApi'));
			},
			http: scriptedHorizon({ passphrase: TESTNET }),
			items: 0,
			account: account(),
		});
		const out = await new StellarV1().execute.call(ctx as never);
		expect(out).toEqual([[]]);
	});

	describe('Stop mode still throws the same error', () => {
		it('wrong network passphrase (Get Account)', async () => {
			const acct = account();
			const ctx = stellarCtx({
				credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: PUBLIC }),
				http: scriptedHorizon({ passphrase: TESTNET, accounts: [acct] }),
				items: 2,
				account: acct,
				continueOnFail: false,
			});
			await expect(new StellarV1().execute.call(ctx as never)).rejects.toMatchObject({
				message: expect.stringContaining('network'),
			});
		});

		it('wrong network passphrase (Check Paid)', async () => {
			const acct = account();
			const ctx = stellarCtx({
				credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: PUBLIC }),
				http: scriptedHorizon({ passphrase: TESTNET, accounts: [acct] }),
				items: 1,
				account: acct,
				operation: 'checkPaid',
				continueOnFail: false,
			});
			await expect(new StellarV1().execute.call(ctx as never)).rejects.toMatchObject({
				message: expect.stringContaining('network'),
			});
		});

		it('missing credential', async () => {
			const ctx = stellarCtx({
				credentials: async () => {
					throw new Error(MISSING('stellarApi'));
				},
				http: scriptedHorizon({ passphrase: TESTNET }),
				items: 2,
				account: account(),
				continueOnFail: false,
			});
			await expect(new StellarV1().execute.call(ctx as never)).rejects.toThrow(MISSING('stellarApi'));
		});
	});
});

function signerCtx(opts: {
	operation: string;
	continueOnFail: boolean;
	items?: number;
	credentials: (name: string) => Promise<Record<string, unknown>>;
	parameters?: (name: string, itemIndex: number) => unknown;
	getNode?: () => unknown;
	http?: ReturnType<typeof scriptedHorizon>;
}) {
	const count = opts.items ?? 2;
	return {
		getInputData: () => Array.from({ length: count }, () => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (opts.parameters) {
				const v = opts.parameters(name, itemIndex);
				if (v !== undefined) return v;
			}
			if (name === 'operation') return opts.operation;
			if (name === 'transactionXdr') return 'AAAA';
			if (name === 'transactionHash') return '';
			if (name === 'submit') return false;
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected parameter ${name}`);
		},
		getCredentials: opts.credentials,
		getNode: opts.getNode ?? (() => ({ name: 'Stellar Signer' })),
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail,
		helpers: { httpRequest: opts.http ?? scriptedHorizon({ passphrase: TESTNET }) },
	};
}

const noCredentials = async (name: string): Promise<Record<string, unknown>> => {
	throw new Error(MISSING(name));
};

describe('Signer: failure before the loop under Continue On Fail', () => {
	for (const operation of ['sign', 'signAndSubmit', 'submit']) {
		it(`a missing or deleted credential gives one refused error item per input item (${operation})`, async () => {
			const ctx = signerCtx({ operation, continueOnFail: true, credentials: noCredentials });
			const out = await new StellarSignerV1().execute.call(ctx as never);
			const items = expectErrorItems(out as Item[][], 2, operation);
			const details = items[0].json.details as { refused?: boolean; asTool?: boolean };
			expect(details.refused).toBe(true);
			expect(details.asTool).toBe(false);
		});

		it(`a credential deleted after it was set gives error items (${operation})`, async () => {
			const ctx = signerCtx({
				operation,
				continueOnFail: true,
				credentials: async () => {
					throw new Error('Credential with ID "abc123" does not exist for type "stellarWalletApi".');
				},
			});
			const out = await new StellarSignerV1().execute.call(ctx as never);
			expectErrorItems(out as Item[][], 2, `deleted ${operation}`);
		});
	}

	for (const value of ['foo', '={{ "sign" }}', '={{ $json.op }}']) {
		it(`an Operation that is not Sign, Sign and Submit or Submit gives error items (${value})`, async () => {
			const ctx = signerCtx({
				operation: value,
				continueOnFail: true,
				credentials: noCredentials,
			});
			const out = await new StellarSignerV1().execute.call(ctx as never);
			const items = expectErrorItems(out as Item[][], 2, `operation ${value}`);
			expect(String(items[0].json.error)).toContain('Select Operation');
		});
	}

	it('Submit with the Stellar API credential missing gives error items and never loads the wallet', async () => {
		const source = sdk.Keypair.random();
		const wallet = walletCredential(source, sdk.Keypair.random().publicKey());
		const asked: string[] = [];
		const ctx = signerCtx({
			operation: 'submit',
			continueOnFail: true,
			credentials: async (name) => {
				asked.push(name);
				if (name === 'stellarWalletApi') return wallet;
				throw new Error(MISSING(name));
			},
		});
		const out = await new StellarSignerV1().execute.call(ctx as never);
		expectErrorItems(out as Item[][], 2, 'submit without API credential');
		expect(asked).toEqual(['stellarApi']);
		expect(JSON.stringify(out)).not.toContain(source.secret());
	});

	it('a failure after the wallet is loaded gives error items without the wallet seed', async () => {
		const source = sdk.Keypair.random();
		const wallet = walletCredential(source, sdk.Keypair.random().publicKey());
		// The seed sits inside a longer word, so only the known-secret scrub can hide it.
		const leaky = `lookup failed for ${source.secret()}9`;
		const ctx = signerCtx({
			operation: 'signAndSubmit',
			continueOnFail: true,
			credentials: async () => wallet,
			getNode: () => {
				throw new Error(leaky);
			},
		});
		const out = await new StellarSignerV1().execute.call(ctx as never);
		const items = expectErrorItems(out as Item[][], 2, 'after wallet load');
		expect(JSON.stringify(out)).not.toContain(source.secret());
		expect((items[0].json.details as { refused?: boolean }).refused).toBe(true);
	});

	it('a Submit parameter read that fails on one item gives that item an error item and keeps the result of the others', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const built = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 600,
		});
		const horizon = scriptedHorizon({
			passphrase: TESTNET,
			accounts: [destination],
			submits: [{ statusCode: 200, body: { successful: true, hash: built.hash, ledger: 1 } }],
		});
		const ctx = signerCtx({
			operation: 'submit',
			continueOnFail: true,
			credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: TESTNET }),
			http: horizon,
			parameters: (name, itemIndex) => {
				if (name === 'transactionXdr') {
					if (itemIndex === 1) throw new Error('Could not resolve the Transaction XDR expression');
					return built.xdr;
				}
				return undefined;
			},
		});
		const out = (await new StellarSignerV1().execute.call(ctx as never)) as Item[][];
		const items = out[0];
		expect(items.length).toBe(2);
		expect(items[0].pairedItem).toEqual({ item: 0 });
		expect(items[1].pairedItem).toEqual({ item: 1 });
		expect(Object.keys(items[1].json).filter((k) => !ERROR_ITEM_KEYS.includes(k))).toEqual([]);
		expect(String(items[1].json.error)).toContain('Transaction XDR expression');
		// item 0 was sent to Horizon once and came back as a result, not an error item
		expect(items[0].json.error).toBeUndefined();
		expect(horizon.posts().length).toBe(1);
	});

	it('zero input items under Continue returns an empty output and does not throw', async () => {
		const ctx = signerCtx({
			operation: 'sign',
			continueOnFail: true,
			items: 0,
			credentials: noCredentials,
		});
		const out = await new StellarSignerV1().execute.call(ctx as never);
		expect(out).toEqual([[]]);
	});

	describe('Stop mode still throws the same error', () => {
		for (const operation of ['sign', 'signAndSubmit', 'submit']) {
			it(`missing credential (${operation})`, async () => {
				const ctx = signerCtx({ operation, continueOnFail: false, credentials: noCredentials });
				const err = await new StellarSignerV1()
					.execute.call(ctx as never)
					.then(
						() => undefined,
						(e: unknown) => e as { message: string; description?: string },
					);
				expect(err).toBeDefined();
				expect(err!.message).toMatch(/requires a Stellar (Wallet )?API credential/);
				expect(err!.description).toContain(MISSING(operation === 'submit' ? 'stellarApi' : 'stellarWalletApi'));
			});
		}

		it('Operation guard', async () => {
			const ctx = signerCtx({ operation: 'foo', continueOnFail: false, credentials: noCredentials });
			await expect(new StellarSignerV1().execute.call(ctx as never)).rejects.toThrow(
				'Select Operation Sign, Sign and Submit, or Submit.',
			);
		});
	});

	it('the control: a per-item failure still gives error items', async () => {
		const ctx = signerCtx({
			operation: 'submit',
			continueOnFail: true,
			credentials: async () => ({ horizonUrl: HORIZON_URL, networkPassphrase: PUBLIC }),
			http: scriptedHorizon({ passphrase: TESTNET }),
		});
		const out = await new StellarSignerV1().execute.call(ctx as never);
		// Submit on a wrong passphrase fails per item (not before the loop)
		expectErrorItems(out as Item[][], 2, 'control');
	});
});
