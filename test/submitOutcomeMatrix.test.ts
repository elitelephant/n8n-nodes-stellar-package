/**
 * Closed-list audit for Horizon submit outcomes.
 * Every {@link ALL_SUBMIT_OUTCOME_KINDS} entry is accounted for here.
 */
import { describe, expect, it, vi } from 'vitest';
import { HorizonTransport, hashFromXdr } from '../transport/horizonTransport';
import {
	ALL_SUBMIT_OUTCOME_KINDS,
	FINAL_SUBMIT_KINDS,
	UNCERTAIN_SUBMIT_KINDS,
} from '../transport/types';
import * as sdk from '@stellar/stellar-sdk/base';

type Case = {
	name: string;
	statusCode: number;
	body: unknown;
	kind: (typeof ALL_SUBMIT_OUTCOME_KINDS)[number];
};

/** HTTP/body → kind. This IS the closed list for classifySubmitResponse. */
const CLASSIFY_CASES: Case[] = [
	{ name: '200 success', statusCode: 200, body: { successful: true, hash: 'aa' }, kind: 'success' },
	{
		name: '200 without successful field',
		statusCode: 200,
		body: { hash: 'aa' },
		kind: 'unknown',
	},
	{
		name: '200 successful false',
		statusCode: 200,
		body: { successful: false },
		kind: 'unknown',
	},
	{
		name: '200 successful without hash',
		statusCode: 200,
		body: { successful: true },
		kind: 'unknown',
	},
	{ name: '200 HTML text', statusCode: 200, body: '<html></html>', kind: 'unknown' },
	{ name: '301 redirect', statusCode: 301, body: {}, kind: 'unknown' },
	{ name: '201 pending', statusCode: 201, body: {}, kind: 'pending' },
	{
		name: 'non-200 with status PENDING',
		statusCode: 202,
		body: { status: 'PENDING' },
		kind: 'pending',
	},
	{
		name: 'non-200 with tx_status PENDING',
		statusCode: 202,
		body: { tx_status: 'PENDING' },
		kind: 'pending',
	},
	{ name: '409 duplicate', statusCode: 409, body: {}, kind: 'duplicate' },
	{
		name: 'non-200 with status DUPLICATE',
		statusCode: 408,
		body: { status: 'DUPLICATE' },
		kind: 'duplicate',
	},
	{
		name: 'non-200 with tx_status DUPLICATE',
		statusCode: 408,
		body: { tx_status: 'DUPLICATE' },
		kind: 'duplicate',
	},
	{ name: '429 rate limited', statusCode: 429, body: {}, kind: 'rate_limited' },
	{ name: '403 submission disabled', statusCode: 403, body: {}, kind: 'submission_disabled' },
	{ name: '415 unsupported media', statusCode: 415, body: {}, kind: 'unsupported_media_type' },
	{ name: '504 timeout', statusCode: 504, body: { title: 'Timeout' }, kind: 'timeout' },
	{
		name: '503 TRY_AGAIN_LATER via status',
		statusCode: 503,
		body: { status: 'TRY_AGAIN_LATER' },
		kind: 'try_again_later',
	},
	{
		name: '503 TRY_AGAIN_LATER via tx_status',
		statusCode: 503,
		body: { tx_status: 'TRY_AGAIN_LATER' },
		kind: 'try_again_later',
	},
	{
		name: '503 stale_history',
		statusCode: 503,
		body: { title: 'Historical DB is too stale' },
		kind: 'stale_history',
	},
	{
		name: '400 malformed by type URL',
		statusCode: 400,
		body: {
			type: 'https://stellar.org/horizon-errors/transaction_malformed',
			title: 'Transaction Malformed',
		},
		kind: 'transaction_malformed',
	},
	{
		name: '400 malformed by title',
		statusCode: 400,
		body: { title: 'Transaction Malformed' },
		kind: 'transaction_malformed',
	},
	{
		name: '400 tx_bad_seq',
		statusCode: 400,
		body: { extras: { result_codes: { transaction: 'tx_bad_seq' } } },
		kind: 'tx_bad_seq',
	},
	{
		name: '400 tx_too_late',
		statusCode: 400,
		body: { extras: { result_codes: { transaction: 'tx_too_late' } } },
		kind: 'tx_too_late',
	},
	{
		name: '400 transaction_failed generic',
		statusCode: 400,
		body: {
			title: 'Transaction Failed',
			extras: { result_codes: { transaction: 'tx_insufficient_fee' } },
		},
		kind: 'transaction_failed',
	},
	{
		name: '400 async ERROR without result codes',
		statusCode: 400,
		body: { tx_status: 'ERROR' },
		kind: 'unknown',
	},
	{ name: '400 HTML text without result codes', statusCode: 400, body: '<html></html>', kind: 'unknown' },
	{ name: '400 empty object', statusCode: 400, body: {}, kind: 'unknown' },
	{ name: '500 server_error', statusCode: 500, body: {}, kind: 'server_error' },
	{ name: '502 server_error', statusCode: 502, body: {}, kind: 'server_error' },
	{ name: '418 unknown', statusCode: 418, body: {}, kind: 'unknown' },
	{ name: '0 unknown', statusCode: 0, body: {}, kind: 'unknown' },
];

function buildSignedPaymentXdr() {
	const kp = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	const account = new sdk.Account(kp.publicKey(), '1');
	const tx = new sdk.TransactionBuilder(account, {
		fee: '100',
		networkPassphrase: sdk.Networks.TESTNET,
		timebounds: { minTime: 1, maxTime: 2000000000 },
	})
		.addOperation(
			sdk.Operation.payment({
				destination,
				asset: sdk.Asset.native(),
				amount: '1',
			}),
		)
		.addMemo(sdk.Memo.text('OUTCOME'))
		.build();
	tx.sign(kp);
	return {
		xdr: tx.toXDR(),
		hash: Buffer.from(tx.hash()).toString('hex'),
		passphrase: sdk.Networks.TESTNET,
		destination,
	};
}

describe('closed submit outcome inventory', () => {
	it('ALL ∪ FINAL ∪ UNCERTAIN partition without gaps or overlap mistakes', () => {
		expect(new Set(ALL_SUBMIT_OUTCOME_KINDS).size).toBe(ALL_SUBMIT_OUTCOME_KINDS.length);
		expect(ALL_SUBMIT_OUTCOME_KINDS.length).toBe(17);

		for (const kind of UNCERTAIN_SUBMIT_KINDS) {
			expect(ALL_SUBMIT_OUTCOME_KINDS.includes(kind)).toBe(true);
			expect(FINAL_SUBMIT_KINDS.includes(kind)).toBe(false);
		}
		for (const kind of FINAL_SUBMIT_KINDS) {
			expect(ALL_SUBMIT_OUTCOME_KINDS.includes(kind)).toBe(true);
			expect(UNCERTAIN_SUBMIT_KINDS.includes(kind)).toBe(false);
		}
		const covered = new Set([...FINAL_SUBMIT_KINDS, ...UNCERTAIN_SUBMIT_KINDS]);
		expect([...covered].sort()).toEqual([...ALL_SUBMIT_OUTCOME_KINDS].sort());
	});

	it('classify cases cover every kind classifySubmitResponse can emit', () => {
		const emitted = new Set(CLASSIFY_CASES.map((c) => c.kind));
		// classify never emits network_error (transport catch) or not_found (lookup shape).
		const classifyEmittable = ALL_SUBMIT_OUTCOME_KINDS.filter(
			(k) => k !== 'network_error' && k !== 'not_found',
		);
		for (const kind of classifyEmittable) {
			expect(emitted.has(kind)).toBe(true);
		}
	});
});

describe('classifySubmitResponse closed matrix', () => {
	const transport = new HorizonTransport({
		httpRequest: async () => ({}),
		horizonUrl: 'https://horizon-testnet.stellar.org',
	});

	for (const c of CLASSIFY_CASES) {
		it(`${c.name} → ${c.kind}`, () => {
			const o = transport.classifySubmitResponse(c.statusCode, c.body);
			expect(o.kind).toBe(c.kind);
			expect(o.statusCode).toBe(c.statusCode);
			const uncertain = UNCERTAIN_SUBMIT_KINDS.includes(o.kind);
			expect(uncertain).toBe(UNCERTAIN_SUBMIT_KINDS.includes(c.kind));
			expect(FINAL_SUBMIT_KINDS.includes(o.kind) || uncertain).toBe(true);
		});
	}
});

describe('uncertain outcomes trigger hash lookup; final do not', () => {
	const httpCases: Array<{
		name: string;
		statusCode: number;
		body: unknown;
		kind: (typeof ALL_SUBMIT_OUTCOME_KINDS)[number];
		expectLookup: boolean;
	}> = [
		{
			name: 'success final',
			statusCode: 200,
			body: { successful: true, hash: 'will-check' },
			kind: 'success',
			expectLookup: false,
		},
		{
			name: 'malformed final',
			statusCode: 400,
			body: {
				type: 'https://stellar.org/horizon-errors/transaction_malformed',
				title: 'Transaction Malformed',
			},
			kind: 'transaction_malformed',
			expectLookup: false,
		},
		{
			name: 'rate_limited final',
			statusCode: 429,
			body: {},
			kind: 'rate_limited',
			expectLookup: false,
		},
		{
			name: 'timeout uncertain',
			statusCode: 504,
			body: { title: 'Timeout' },
			kind: 'timeout',
			expectLookup: true,
		},
		{
			name: 'duplicate uncertain',
			statusCode: 409,
			body: {},
			kind: 'duplicate',
			expectLookup: true,
		},
		{
			name: 'pending uncertain',
			statusCode: 201,
			body: { status: 'PENDING' },
			kind: 'pending',
			expectLookup: true,
		},
		{
			name: 'tx_bad_seq uncertain',
			statusCode: 400,
			body: { extras: { result_codes: { transaction: 'tx_bad_seq' } } },
			kind: 'tx_bad_seq',
			expectLookup: true,
		},
		{
			name: 'tx_too_late uncertain',
			statusCode: 400,
			body: { extras: { result_codes: { transaction: 'tx_too_late' } } },
			kind: 'tx_too_late',
			expectLookup: true,
		},
		{
			name: 'try_again_later uncertain',
			statusCode: 503,
			body: { tx_status: 'TRY_AGAIN_LATER' },
			kind: 'try_again_later',
			expectLookup: true,
		},
		{
			name: 'stale_history uncertain',
			statusCode: 503,
			body: {},
			kind: 'stale_history',
			expectLookup: true,
		},
		{
			name: 'server_error uncertain',
			statusCode: 500,
			body: {},
			kind: 'server_error',
			expectLookup: true,
		},
	];

	for (const c of httpCases) {
		it(`${c.name}: lookup=${c.expectLookup}`, async () => {
			const { xdr, hash, passphrase } = buildSignedPaymentXdr();
			const lookupHash = hashFromXdr(xdr, passphrase);
			expect(lookupHash).toBe(hash);

			// Pre-submit idempotency lookup must 404 until POST (finding 26).
			let posted = false;
			const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
				const url = String(opts.url);
				if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
					return { network_passphrase: passphrase };
				}
				if (url.endsWith('/transactions') && opts.method === 'POST') {
					posted = true;
					const body =
						c.kind === 'success'
							? { successful: true, hash: lookupHash }
							: c.body;
					return { statusCode: c.statusCode, body, headers: {} };
				}
				if (url.includes(`/transactions/${lookupHash}`)) {
					if (!posted) {
						return { statusCode: 404, body: {}, headers: {} };
					}
					return {
						statusCode: 200,
						body: { successful: true, hash: lookupHash },
						headers: {},
					};
				}
				throw new Error(`unexpected url ${url}`);
			});

			const transport = new HorizonTransport({
				httpRequest: httpRequest as never,
				horizonUrl: 'https://horizon-testnet.stellar.org',
				lookupAttempts: 1,
				lookupDelayMs: 0,
			});
			const result = await transport.submitAndResolve(xdr, {
				networkPassphrase: passphrase,
				skipMemoRequiredCheck: true,
			});
			expect(result.submit.kind).toBe(c.kind);
			const lookupCalls = httpRequest.mock.calls.filter((call) =>
				String(call[0].url).includes(`/transactions/${lookupHash}`),
			);
			// Always one pre-submit idempotency GET (finding 26). Uncertain kinds add retry GETs.
			if (c.expectLookup) {
				expect(lookupCalls.length).toBeGreaterThanOrEqual(2);
				expect(result.lookup?.found).toBe(true);
				if (c.kind === 'duplicate') {
					// Fail-closed: already on ledger is not a fresh settled payment.
					expect(result.alreadyOnLedger).toBe(true);
					expect(result.settled).toBe(false);
				} else {
					expect(result.settled).toBe(true);
				}
			} else {
				expect(lookupCalls.length).toBe(1);
				expect(result.lookup).toBeUndefined();
				expect(result.settled).toBe(c.kind === 'success');
				expect(result.alreadyOnLedger).toBeFalsy();
			}
		});
	}

	it('network_error on submit is uncertain and looks up', async () => {
		const { xdr, hash, passphrase } = buildSignedPaymentXdr();
		let posted = false;
		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posted = true;
				const err = new Error('socket hang up') as Error & { statusCode?: number };
				throw err;
			}
			if (url.includes(`/transactions/${hash}`)) {
				if (!posted) {
					return { statusCode: 404, body: {}, headers: {} };
				}
				return { statusCode: 200, body: { successful: true, hash }, headers: {} };
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 1,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('network_error');
		expect(UNCERTAIN_SUBMIT_KINDS.includes('network_error')).toBe(true);
		expect(result.lookup?.found).toBe(true);
		expect(result.settled).toBe(true);
	});

	it('F07 stop-the-line: mismatched recovery lookup must not settle success', async () => {
		const { xdr, hash, passphrase } = buildSignedPaymentXdr();
		const foreign = 'dd'.repeat(32);
		let posted = false;
		const httpRequest = vi.fn(async (opts: Record<string, unknown>) => {
			const url = String(opts.url);
			if (url.endsWith('stellar.org/') || url.endsWith('stellar.org')) {
				return { network_passphrase: passphrase };
			}
			if (url.endsWith('/transactions') && opts.method === 'POST') {
				posted = true;
				return { statusCode: 504, body: { title: 'Timeout' }, headers: {} };
			}
			if (url.includes(`/transactions/${hash}`)) {
				if (!posted) {
					return { statusCode: 404, body: {}, headers: {} };
				}
				return {
					statusCode: 200,
					body: { successful: true, hash: foreign },
					headers: {},
				};
			}
			throw new Error(`unexpected url ${url}`);
		});
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
			lookupAttempts: 2,
			lookupDelayMs: 0,
		});
		const result = await transport.submitAndResolve(xdr, {
			networkPassphrase: passphrase,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('timeout');
		expect(result.settled).toBe(false);
		expect(result.lookup?.found).toBe(false);
		expect(result.alreadyOnLedger).toBeFalsy();
	});
});

describe('suggestFee / makeTimeBounds (transport fee + time bounds)', () => {
	it('suggestFee floors at 100 stroops per op and multiplies operations', async () => {
		const httpRequest = vi.fn(async () => ({ last_ledger_base_fee: 50 }));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(await transport.suggestFee(1)).toBe('100');
		expect(await transport.suggestFee(3)).toBe('300');

		const http2 = vi.fn(async () => ({ last_ledger_base_fee: '250' }));
		const t2 = new HorizonTransport({
			httpRequest: http2 as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(await t2.suggestFee(2)).toBe('500');

		const http3 = vi.fn(async () => ({ last_ledger_base_fee: 'nope' }));
		const t3 = new HorizonTransport({
			httpRequest: http3 as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(await t3.suggestFee(1)).toBe('100');
	});

	it('suggestFee uses fee_charged.p50 when higher than base', async () => {
		const httpRequest = vi.fn(async () => ({
			last_ledger_base_fee: 100,
			fee_charged: { p50: '5000', p90: '20000' },
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(await transport.suggestFee(1)).toBe('5000');
		expect(await transport.suggestFee(2)).toBe('10000');
	});

	it('suggestFee caps at maxFee when provided (N2B / wallet Maximum Fee)', async () => {
		const httpRequest = vi.fn(async () => ({
			last_ledger_base_fee: 100,
			fee_charged: { p50: '5838', p90: '20000' },
		}));
		const transport = new HorizonTransport({
			httpRequest: httpRequest as never,
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(await transport.suggestFee(1, { maxFee: 1000 })).toBe('1000');
		expect(await transport.suggestFee(1, { maxFee: 10_000 })).toBe('5838');
		expect(await transport.suggestFee(2, { maxFee: 1000 })).toBe('1000');
	});

	it('makeTimeBounds refuses open-ended maxTime=0 unless allowOpenEnded', () => {
		const transport = new HorizonTransport({
			httpRequest: async () => ({}),
			horizonUrl: 'https://horizon-testnet.stellar.org',
		});
		expect(() => transport.makeTimeBounds(0, 0)).toThrow(/open-ended time bounds/);
		expect(transport.makeTimeBounds(1, 0, { allowOpenEnded: true })).toEqual({
			minTime: 1,
			maxTime: 0,
		});
		expect(transport.makeTimeBounds(10, 99)).toEqual({ minTime: 10, maxTime: 99 });
	});
});
