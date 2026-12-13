/**
 * Hunt-2026-12-12 Signer/Submit/policy remediation regressions (H-SEQ, H-HTTP, H-UNSETTLED,
 * H-STOP, H-BOOL, H-OPUI, H-CAP, H-GAP, M-LEAK). Fake Horizon only — no live network.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { fakeHorizonHttp } from './helpers/fakeHorizon';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	checkPolicy,
	policyTransactionFromDecoded,
	hasNonTimePreconditions,
	MAX_SIGNABLE_SEQUENCE,
} = require(join(root, 'dist/nodes/StellarSigner/checkPolicy.js')) as typeof import('../nodes/StellarSigner/checkPolicy');

const { parsePolicyFields } = require(join(
	root,
	'dist/nodes/StellarSigner/policyParse.js',
)) as typeof import('../nodes/StellarSigner/policyParse');

const {
	StellarSigner,
	parseSubmitToHorizonFlag,
} = require(join(
	root,
	'dist/nodes/StellarSigner/StellarSigner.node.js',
)) as typeof import('../nodes/StellarSigner/StellarSigner.node');

const { dryCheckWithinPolicy, signWithinPolicy } = require(join(
	root,
	'dist/nodes/StellarSigner/signWithinPolicy.js',
)) as typeof import('../nodes/StellarSigner/signWithinPolicy');

const {
	HorizonTransport,
	normalizeHorizonUrl,
} = require(join(root, 'dist/transport/horizonTransport.js')) as typeof import('../transport/horizonTransport');

const { HorizonTransportError } = require(join(
	root,
	'dist/transport/types.js',
)) as typeof import('../transport/types');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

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

describe('H-SEQ: non-time preconditions / absurd sequence', () => {
	it('refuses minAccountSequence brick envelope (hunt brick shape)', () => {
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

describe('H-HTTP: require matching hash; https Horizon', () => {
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
				// Redirect-shaped list body (no hash) — hunt H-HTTP.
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
		});
		// Fail-closed classify: HTTP 200 without successful:true is transaction_failed
		// (not success), so the redirect-shaped list body cannot settle as paid.
		const result = await transport.submitAndResolve(signed.signedXdr, {
			networkPassphrase: PASSPHRASE,
			expectedHash: hash,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('transaction_failed');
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

describe('H-BOOL: strict Submit to Horizon parse', () => {
	it('parseSubmitToHorizonFlag treats string false as false', () => {
		const node = { name: 'Stellar Signer' } as never;
		expect(parseSubmitToHorizonFlag('false', node, 0)).toBe(false);
		expect(parseSubmitToHorizonFlag('true', node, 0)).toBe(true);
		expect(parseSubmitToHorizonFlag(false, node, 0)).toBe(false);
		expect(parseSubmitToHorizonFlag(true, node, 0)).toBe(true);
		expect(() => parseSubmitToHorizonFlag('maybe', node, 0)).toThrow(/true or false/);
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
		const node = new StellarSigner();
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

describe('H-OPUI: Operation not 1:1 with credentials', () => {
	it('Operation options include a decoy so n8n does not hide the field', () => {
		const desc = new StellarSigner().description;
		const resource = desc.properties.find((p) => p.name === 'resource');
		expect(resource).toBeDefined();
		const op = desc.properties.find((p) => p.name === 'operation');
		expect(op).toBeDefined();
		if (!op || op.type !== 'options' || !op.options) throw new Error('operation');
		expect(op.displayOptions?.show?.resource).toEqual(['transaction']);
		const values = op.options.map((o) => ('value' in o ? o.value : undefined));
		expect(values).toContain('sign');
		expect(values).toContain('submit');
		expect(values).toContain('_editorDecoy');
		expect(values.length).toBeGreaterThan(2);
		const sign = op.options.find((o) => 'value' in o && o.value === 'sign');
		const submit = op.options.find((o) => 'value' in o && o.value === 'submit');
		const decoy = op.options.find((o) => 'value' in o && o.value === '_editorDecoy');
		expect(sign && 'action' in sign ? sign.action : '').toMatch(/Sign/);
		expect(submit && 'action' in submit ? submit.action : '').toMatch(/Submit/);
		expect(sign && 'action' in sign ? sign.action : '').not.toEqual(
			submit && 'action' in submit ? submit.action : '',
		);
		// Scanner requires action on every Operation option (eslint-disable is ignored by scan).
		// Wording must discourage Agent use; execute still refuses. Residual: may still be listed.
		const decoyAction = decoy && 'action' in decoy ? decoy.action : undefined;
		expect(decoyAction).toMatch(/do not use|placeholder|decoy/i);
		expect(decoyAction).not.toMatch(/sign|submit|horizon|wallet|payment/i);
		expect(decoy && 'description' in decoy ? decoy.description : '').toMatch(/not used/i);
		// Auto Agent tool labels use Operation `action` texts; decoy must not look callable.
		const agentActions = op.options
			.filter((o): o is { value: string; action: string } => 'value' in o && 'action' in o && typeof o.action === 'string')
			.map((o) => ({ value: o.value, action: o.action }));
		expect(agentActions.map((a) => a.value).sort()).toEqual(['_editorDecoy', 'sign', 'submit']);
		expect(agentActions.find((a) => a.value === '_editorDecoy')?.action).toMatch(/do not use/i);
	});

	it('execute refuses the decoy before credentials or spend', async () => {
		const node = new StellarSigner();
		const calls: string[] = [];
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name: string) => {
				calls.push(`param:${name}`);
				if (name === 'operation') return '_editorDecoy';
				throw new Error(name);
			},
			getCredentials: async (name: string) => {
				calls.push(`cred:${name}`);
				throw new Error(`unexpected credential ${name}`);
			},
			getNode: () => ({ name: 'Stellar Signer' }),
			continueOnFail: () => false,
		};
		await expect(node.execute.call(ctx as never)).rejects.toThrow(/Sign or Submit|not used/i);
		expect(calls).toEqual(['param:operation']);
		expect(calls.some((c) => c.startsWith('cred:'))).toBe(false);
	});
});

describe('H-CAP: execution-scoped caps; no split-across-runs advice', () => {
	it('over-total refusal names workflow-execution scope and does not suggest splitting', () => {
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
		expect(violation?.description ?? '').not.toMatch(/split across runs/i);
		expect(violation?.description ?? '').toMatch(/workflow execution/i);
		expect(violation?.description ?? '').toMatch(/Loop|tool call/i);
	});
});

describe('H-UNSETTLED / H-STOP / H-GAP', () => {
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
		const node = new StellarSigner();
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
		const node = new StellarSigner();
		await expect(node.execute.call(ctx as never)).rejects.toThrow(
			new RegExp(`already submitted.*${first.hash}|${first.hash}.*already submitted`, 'i'),
		);
	});

	it(
		'Continue batch: tx_bad_seq after refuse mentions rebuild / refused index',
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
				return {
					statusCode: 400,
					body: {
						title: 'Transaction Failed',
						extras: { result_codes: { transaction: 'tx_bad_seq' } },
					},
					headers: {},
				};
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
		const node = new StellarSigner();
		const out = await node.execute.call(ctx as never);
		const rows = out[0].map((r) => r.json as Record<string, unknown>);
		expect(rows[0].submitted).toBe(true);
		expect(
			(rows[1].details as Record<string, unknown> | undefined)?.refused ?? rows[1].refused,
		).toBe(true);
		expect(String(rows[2].error ?? '')).toMatch(/refused|Rebuild|tx_bad_seq/i);
		expect(String(rows[2].error ?? '')).toMatch(/index 1|do not rebuild/i);
		},
		20_000,
	);
});

describe('M-LEAK: passphrase mismatch does not echo credential value', () => {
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
		const node = new StellarSigner();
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
