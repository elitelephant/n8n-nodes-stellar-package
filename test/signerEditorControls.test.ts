/**
 * Signer / Submit / policy editor and execute control regressions.
 * Fake Horizon only — no live network.
 */
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';
import { postCount, signerContext } from './helpers/signerContext';
import {
	checkPolicy,
	policyTransactionFromDecoded,
	hasNonTimePreconditions,
	MAX_SIGNABLE_SEQUENCE,
} from '../nodes/StellarSigner/checkPolicy';
import { parsePolicyFields } from '../nodes/StellarSigner/policyParse';
import { parseSubmitToHorizonFlag } from '../nodes/StellarSigner/execute';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import { dryCheckWithinPolicy, signWithinPolicy } from '../nodes/StellarSigner/signWithinPolicy';
import {
	HorizonTransport,
	normalizeHorizonUrl,
} from '../transport/horizonTransport';
import { HorizonTransportError } from '../transport/types';
import * as sdk from '@stellar/stellar-sdk/base';

const PASSPHRASE = sdk.Networks.TESTNET;
const NOW = Math.floor(Date.now() / 1000);
const FUTURE = NOW + 300;

function policyFor(dest: string, maxXlm = '10') {
	const parsed = parsePolicyFields({
		maxAmounts: `XLM=${maxXlm}`,
		allowedDestinations: dest,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee: 1000,
		allowMessageSigning: false,
	});
	if (!parsed.ok) throw new Error('policy');
	return parsed.policy;
}

function buildPayment(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	sequence?: string;
	minAccountSequence?: string;
	maxTime?: number;
}): { xdr: string; hash: string } {
	const seqBase = opts.sequence ?? '10';
	// Account constructor takes last-used sequence; build() uses last+1.
	const lastUsed = (BigInt(seqBase) - 1n).toString();
	const account = new sdk.Account(opts.source.publicKey(), lastUsed);
	let builder = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime ?? FUTURE },
	});
	if (opts.minAccountSequence !== undefined) {
		builder = builder.setMinAccountSequence(opts.minAccountSequence) as typeof builder;
	}
	builder = builder.addOperation(
		sdk.Operation.payment({
			destination: opts.destination,
			asset: sdk.Asset.native(),
			amount: opts.amount,
		}),
	) as typeof builder;
	const tx = builder.build();
	return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString('hex') };
}

function walletFor(source: ReturnType<typeof sdk.Keypair.random>, dest: string, maxXlm = '10') {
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
	submit?: boolean | string;
}) {
	const node = { name: 'Stellar Signer' };
	return {
		getInputData: () => opts.items.map(() => ({ json: {} })),
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			if (name === 'operation') return 'sign';
			if (name === 'transactionXdr') return opts.items[itemIndex]?.xdr ?? '';
			if (name === 'submit') {
				if (opts.submit !== undefined) return opts.submit;
				return fallback ?? false;
			}
			if (name === 'transactionHash') return '';
			if (fallback !== undefined) return fallback;
			throw new Error(`unexpected ${name}`);
		},
		getCredentials: vi.fn(async () => opts.wallet),
		getNode: () => node,
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail === true,
		helpers: { httpRequest: opts.httpRequest },
	};
}

describe('Non-time preconditions / absurd sequence', () => {
	it('refuses minAccountSequence brick envelope', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({
			source,
			destination: dest,
			amount: '0.0000001',
			sequence: '9223372036854775807',
			minAccountSequence: '0',
		});
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		expect(hasNonTimePreconditions(decoded as never)).toBe(true);
		const dry = dryCheckWithinPolicy({
			unsignedXdr: xdr,
			networkPassphrase: PASSPHRASE,
			policy: policyFor(dest),
			walletPublicKey: source.publicKey(),
			nowSeconds: NOW,
		});
		expect(dry.ok).toBe(false);
		if (dry.ok) return;
		expect(dry.kind).toBe('policy');
		if (dry.kind === 'policy') {
			expect(dry.violation.message).toMatch(/non-time preconditions/);
			expect(dry.violation.description).toMatch(/minAccountSequence|Rebuild/);
		}
	});

	it('refuses absurdly high sequence without V2 preconditions', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const high = (MAX_SIGNABLE_SEQUENCE + 1n).toString();
		const { xdr } = buildPayment({
			source,
			destination: dest,
			amount: '0.0000001',
			sequence: high,
		});
		const dry = dryCheckWithinPolicy({
			unsignedXdr: xdr,
			networkPassphrase: PASSPHRASE,
			policy: policyFor(dest),
			walletPublicKey: source.publicKey(),
			nowSeconds: NOW,
		});
		expect(dry.ok).toBe(false);
		if (dry.ok) return;
		expect(dry.kind).toBe('policy');
		if (dry.kind === 'policy') {
			expect(dry.violation.message).toMatch(/sequence number is too high/);
		}
	});

	it('still accepts a normal Build-shaped payment', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({ source, destination: dest, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		expect(tx.hasNonTimePreconditions).toBe(false);
		expect(checkPolicy(policyFor(dest), tx, { nowSeconds: NOW })).toBeUndefined();
	});
});

describe('Require matching hash; https Horizon', () => {
	it('normalizeHorizonUrl upgrades public http:// to https://; keeps local http', () => {
		expect(normalizeHorizonUrl('http://horizon-testnet.stellar.org')).toBe(
			'https://horizon-testnet.stellar.org',
		);
		expect(normalizeHorizonUrl('http://localhost:8000')).toBe('http://localhost:8000');
	});

	it('submitAndResolve refuses 200 without a transaction hash', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr, hash } = buildPayment({ source, destination: dest, amount: '1' });
		const signed = signWithinPolicy({
			unsignedXdr: xdr,
			networkPassphrase: PASSPHRASE,
			secretKey: source.secret(),
			policy: policyFor(dest),
			nowSeconds: NOW,
		});
		expect(signed.ok).toBe(true);
		if (!signed.ok) return;

		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: PASSPHRASE };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				// Redirect-shaped list body (no hash).
				return {
					statusCode: 200,
					body: {
						_links: {},
						_embedded: { records: [{ hash: 'deadbeef', ledger: 1 }] },
					},
					headers: {},
				};
			}
			throw new Error(`unexpected ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupDelayMs: 0,
		});
		// HTTP 200 without a transaction record for this hash is uncertain (not success,
		// not a final reject): the redirect-shaped list body cannot settle as paid, and
		// the hash lookup decides.
		const result = await transport.submitAndResolve(signed.signedXdr, {
			networkPassphrase: PASSPHRASE,
			expectedHash: hash,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(result.settled).toBe(false);
	});

	it('submitAndResolve settles only when body.hash matches', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({ source, destination: dest, amount: '1' });
		const signed = signWithinPolicy({
			unsignedXdr: xdr,
			networkPassphrase: PASSPHRASE,
			secretKey: source.secret(),
			policy: policyFor(dest),
			nowSeconds: NOW,
		});
		expect(signed.ok).toBe(true);
		if (!signed.ok) return;

		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			submit: {
				statusCode: 200,
				body: { hash: signed.hash, successful: true, ledger: 1 },
			},
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		const result = await transport.submitAndResolve(signed.signedXdr, {
			networkPassphrase: PASSPHRASE,
			expectedHash: signed.hash,
			skipMemoRequiredCheck: true,
		});
		expect(result.settled).toBe(true);
	});
});

describe('Strict Submit to Horizon parse', () => {
	it('parseSubmitToHorizonFlag treats string false as false', () => {
		const node = { name: 'Stellar Signer' } as never;
		expect(parseSubmitToHorizonFlag('false', node, 0)).toBe(false);
		expect(parseSubmitToHorizonFlag('true', node, 0)).toBe(true);
		expect(parseSubmitToHorizonFlag(false, node, 0)).toBe(false);
		expect(parseSubmitToHorizonFlag(true, node, 0)).toBe(true);
		expect(() => parseSubmitToHorizonFlag('maybe', node, 0)).toThrow(/true or false/);
	});

	it('an unset Submit to Horizon flag means do not submit', async () => {
		const node = { name: 'Stellar Signer' } as never;
		expect(parseSubmitToHorizonFlag(undefined, node, 0)).toBe(false);
		expect(parseSubmitToHorizonFlag(null, node, 0)).toBe(false);

		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({ source, destination: dest, amount: '1' });
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const ctx = signerContext({
			operation: 'sign',
			wallet: walletFor(source, dest),
			items: [{ xdr }],
			httpRequest,
			parameters: { submit: undefined },
		});
		const out = await new StellarSignerV1().execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json.signedXdr).toBeTruthy();
		expect(json.submitted).toBe(false);
		expect(postCount(httpRequest)).toBe(0);
	});

	it('Sign with submit="false" does not POST /transactions', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({ source, destination: dest, amount: '1' });
		const httpRequest = fakeHorizonHttp({ passphrase: PASSPHRASE, accountId: dest });
		const ctx = createSignCtx({
			wallet: walletFor(source, dest),
			items: [{ xdr }],
			httpRequest,
			submit: 'false',
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json.signedXdr).toBeTruthy();
		expect(json.submitted).toBe(false);
		const posts = httpRequest.mock.calls.filter(
			(c) => String(c[0].method ?? 'GET').toUpperCase() === 'POST',
		);
		expect(posts).toHaveLength(0);
	});
});

describe('Operation not 1:1 with credentials (signAndSubmit keeps Operation visible)', () => {
	it('Operation has Sign, Sign and Submit, Submit with distinct Agent actions', () => {
		const desc = new StellarSignerV1().description;
		const resource = desc.properties.find((p) => p.name === 'resource');
		expect(resource).toBeDefined();
		const op = desc.properties.find((p) => p.name === 'operation');
		expect(op).toBeDefined();
		if (!op || op.type !== 'options' || !op.options) throw new Error('operation');
		expect(op.displayOptions?.show?.resource).toEqual(['transaction']);
		const values = op.options.map((o) => ('value' in o ? o.value : undefined));
		expect(values).toEqual(['sign', 'signAndSubmit', 'submit']);
		expect(values).not.toContain('_editorDecoy');
		const sign = op.options.find((o) => 'value' in o && o.value === 'sign');
		const signSubmit = op.options.find((o) => 'value' in o && o.value === 'signAndSubmit');
		const submit = op.options.find((o) => 'value' in o && o.value === 'submit');
		const signAction = sign && 'action' in sign ? String(sign.action) : '';
		const signSubmitAction =
			signSubmit && 'action' in signSubmit ? String(signSubmit.action) : '';
		const submitAction = submit && 'action' in submit ? String(submit.action) : '';
		// Sign can pay when its Submit to Horizon switch is on, so its text must not say it
		// does not submit; it names the switch instead.
		expect(signAction).not.toMatch(/without\s+submit/i);
		expect(signAction).toMatch(/submit/i);
		expect(signAction).toMatch(/only if|when/i);
		expect(signAction).toMatch(/switch|toggle/i);
		expect(signAction).not.toMatch(/\bpays\b/i);
		expect(signSubmitAction).toMatch(/submit to Horizon/i);
		expect(signSubmitAction).not.toMatch(/horizon pays/i);
		expect(submitAction).toMatch(/already[- ]signed/i);
		expect(new Set([signAction, signSubmitAction, submitAction]).size).toBe(3);
		// Each operation has its own credential (test/signerCredentials.test.ts), but no
		// credential is tied to Operation by that property's own name: the editor would
		// take Operation for an authentication selector, hide it and let the picked
		// credential rewrite it.
		const creds = desc.credentials ?? [];
		expect(creds.map((c) => c.name).sort()).toEqual(['stellarApi', 'stellarWalletApi']);
		for (const c of creds) {
			expect(c.required).toBe(true);
			expect(c.displayOptions?.show?.operation).toBeUndefined();
			expect(c.displayOptions?.hide).toBeUndefined();
		}
	});
});

describe('Manual default tool text names what each operation does', () => {
	it('the node description names all three operations and says which one pays', () => {
		const text = String(new StellarSignerV1().description.description);
		expect(text).toMatch(/\bSign\b/);
		expect(text).toMatch(/Sign and Submit/);
		expect(text).toMatch(/\bSubmit\b[^]*already signed/i);
		expect(text).toMatch(/Submit to Horizon/i);
		expect(text).toMatch(/Sign and Submit[^.]*(pays|submits)/i);
		expect(text.length).toBeLessThan(400);
	});
});

describe('Run-scoped caps; no split-across-runs advice', () => {
	it('over-total refusal names the top-level run scope and does not suggest splitting', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const spent = new Map<string, bigint>();
		const first = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(
				buildPayment({ source, destination: dest, amount: '6' }).xdr,
				PASSPHRASE,
			) as never,
		);
		expect(
			checkPolicy(policyFor(dest, '10'), first, { spentByAsset: spent, nowSeconds: NOW }),
		).toBeUndefined();
		const second = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(
				buildPayment({ source, destination: dest, amount: '6' }).xdr,
				PASSPHRASE,
			) as never,
		);
		const violation = checkPolicy(policyFor(dest, '10'), second, {
			spentByAsset: spent,
			nowSeconds: NOW,
		});
		expect(violation?.message).toMatch(/exceeds 'Maximum Amounts'/);
		expect(violation?.description ?? '').not.toMatch(/split/i);
		expect(violation?.description ?? '').toMatch(/top-level run/i);
		expect(violation?.description ?? '').toMatch(/Loop/);
		expect(violation?.description ?? '').toMatch(/tool call/i);
		expect(violation?.description ?? '').toMatch(/sub-workflow/i);
	});
});

describe('Unsettled / stop / gap submit behaviour', () => {
	it('Sign+Submit timeout message carries hash and do-not-rebuild', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr, hash } = buildPayment({ source, destination: dest, amount: '1' });
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			submit: { statusCode: 504, body: { title: 'Timeout' } },
			lookupByHash: {
				[hash]: { statusCode: 404, body: { status: 404 } },
			},
		});
		const ctx = createSignCtx({
			wallet: walletFor(source, dest),
			items: [{ xdr }],
			httpRequest,
			submit: true,
			continueOnFail: true,
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		const details = (json.details ?? {}) as Record<string, unknown>;
		expect(String(json.error)).toMatch(/do not rebuild/i);
		expect(String(json.error)).toMatch(/may have been paid/i);
		expect(String(json.error)).toContain(String(details.hash ?? json.hash));
		expect(details.submitted).toBeNull();
		expect(details.outcomeUnknown).toBe(true);
		expect(details.signedXdr).toBeTruthy();
	}, 20_000);

	it('Stop mode after a settled item names the paid hash on later refuse', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const first = buildPayment({ source, destination: dest, amount: '0.6', sequence: '11' });
		const second = buildPayment({ source, destination: dest, amount: '0.6', sequence: '12' });
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			submit: {
				statusCode: 200,
				body: { hash: first.hash, successful: true, ledger: 1 },
			},
		});
		// Cap 1 XLM: first 0.6 settles; second refuses on Maximum Amounts (0.6+0.6).
		const ctx = createSignCtx({
			wallet: walletFor(source, dest, '1'),
			items: [{ xdr: first.xdr }, { xdr: second.xdr }],
			httpRequest,
			submit: true,
			continueOnFail: false,
		});
		const node = new StellarSignerV1();
		await expect(node.execute.call(ctx as never)).rejects.toThrow(
			new RegExp(`already submitted.*${first.hash}|${first.hash}.*already submitted`, 'i'),
		);
	});

	it(
		'Continue batch: after refuse, later items abort without submit (no may-have-been-paid)',
		async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const item0 = buildPayment({ source, destination: dest, amount: '0.5', sequence: '20' });
		const item1 = buildPayment({ source, destination: dest, amount: '500', sequence: '21' });
		const item2 = buildPayment({ source, destination: dest, amount: '0.5', sequence: '22' });

		let submitCount = 0;
		const httpRequest = vi.fn(async (req: Record<string, unknown>) => {
			const url = String(req.url ?? '');
			const method = String(req.method ?? 'GET').toUpperCase();
			if (method === 'GET' && (url.endsWith('stellar.org/') || url.endsWith('stellar.org'))) {
				return { network_passphrase: PASSPHRASE };
			}
			if (method === 'GET' && url.includes(`/accounts/${dest}`)) {
				return { id: dest, account_id: dest, data: {}, data_attr: {} };
			}
			if (method === 'POST' && /\/transactions\/?$/.test(url)) {
				submitCount += 1;
				if (submitCount === 1) {
					return {
						statusCode: 200,
						body: { hash: item0.hash, successful: true, ledger: 1 },
						headers: {},
					};
				}
				throw new Error(`unexpected extra submit #${submitCount}`);
			}
			if (method === 'GET' && url.includes('/transactions/')) {
				return { statusCode: 404, body: { status: 404 }, headers: {} };
			}
			throw new Error(`unexpected ${method} ${url}`);
		});

		const ctx = createSignCtx({
			wallet: walletFor(source, dest, '100'),
			items: [{ xdr: item0.xdr }, { xdr: item1.xdr }, { xdr: item2.xdr }],
			httpRequest: httpRequest as never,
			submit: true,
			continueOnFail: true,
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const rows = out[0].map((r) => r.json as Record<string, unknown>);
		expect(rows[0].submitted).toBe(true);
		expect(
			(rows[1].details as Record<string, unknown> | undefined)?.refused ?? rows[1].refused,
		).toBe(true);
		expect(submitCount).toBe(1);
		const abortMsg = String(rows[2].error ?? '');
		expect(abortMsg).toMatch(/aborted|Rebuild|index 1/i);
		expect(abortMsg).not.toMatch(/may have been paid/i);
		expect(
			(rows[2].details as Record<string, unknown> | undefined)?.refused ?? rows[2].refused,
		).toBe(true);
		},
		20_000,
	);

	it('transaction_failed message surfaces op_underfunded and hash', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr, hash } = buildPayment({ source, destination: dest, amount: '1' });
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
			submit: {
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: {
						result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] },
					},
				},
			},
		});
		const ctx = createSignCtx({
			wallet: walletFor(source, dest),
			items: [{ xdr }],
			httpRequest,
			submit: true,
			continueOnFail: true,
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(String(json.error)).toMatch(/op_underfunded/);
		expect(String(json.error)).toContain(hash);
		expect(String(json.error)).toMatch(/Nothing was paid|rejected/i);
		expect(String(json.error)).not.toMatch(/may have been paid/i);
	}, 20_000);
});

describe('Passphrase mismatch does not echo credential value', () => {
	it('assertNetworkPassphrase message omits the credential passphrase', async () => {
		const secretLooking = 'S' + 'A'.repeat(55);
		const httpRequest = vi.fn(async () => ({
			network_passphrase: PASSPHRASE,
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		await expect(transport.assertNetworkPassphrase(secretLooking)).rejects.toSatisfy(
			(err: unknown) => {
				expect(err).toBeInstanceOf(HorizonTransportError);
				const message = (err as Error).message;
				expect(message).toMatch(/does not match the credential Network Passphrase/);
				expect(message).not.toContain(secretLooking);
				return true;
			},
		);
	});
});

describe('Low pack: refused on bad XDR; double-sign refuse', () => {
	it('dryCheck refuses undecodable XDR', () => {
		const dry = dryCheckWithinPolicy({
			unsignedXdr: 'not-valid-xdr',
			networkPassphrase: PASSPHRASE,
			policy: policyFor(sdk.Keypair.random().publicKey()),
			nowSeconds: NOW,
		});
		expect(dry.ok).toBe(false);
		if (dry.ok) return;
		expect(dry.kind).toBe('invalid_xdr');
	});

	it('Continue path marks invalid XDR as refused:true under details', async () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const httpRequest = fakeHorizonHttp({
			passphrase: PASSPHRASE,
			accountId: dest,
		});
		const ctx = createSignCtx({
			httpRequest,
			wallet: walletFor(source, dest),
			items: [{ xdr: '%%%%' }],
			continueOnFail: true,
		});
		const node = new StellarSignerV1();
		const out = await node.execute.call(ctx as never);
		const row = out[0][0]!.json as Record<string, unknown>;
		expect(row.error).toMatch(/could not be decoded/i);
		expect((row.details as Record<string, unknown>).refused).toBe(true);
	});

	it('refuses signing an envelope this wallet already signed', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const { xdr } = buildPayment({ source, destination: dest, amount: '1' });
		const first = signWithinPolicy({
			unsignedXdr: xdr,
			secretKey: source.secret(),
			networkPassphrase: PASSPHRASE,
			policy: policyFor(dest),
			nowSeconds: NOW,
		});
		expect(first.ok).toBe(true);
		if (!first.ok) return;
		const second = dryCheckWithinPolicy({
			unsignedXdr: first.signedXdr,
			networkPassphrase: PASSPHRASE,
			policy: policyFor(dest),
			walletPublicKey: source.publicKey(),
			nowSeconds: NOW,
		});
		expect(second.ok).toBe(false);
		if (second.ok) return;
		expect(second.kind).toBe('invalid_xdr');
		expect(second.message).toMatch(/already has a signature/i);
	});
});
