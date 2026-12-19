/**
 * Horizon response bodies are bounded where they leave the code (errors, error
 * items and success items), never before the code has read them. A huge body
 * leaves a short copy that keeps the outcome fields (hash, successful, ledger,
 * type, title, detail, result codes); a secret seed that straddles the cut is
 * hidden before the cut. A large success answer with the right hash still
 * settles, and a large reject still names its result codes.
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { boundBody, BODY_BOUND_BYTES } from '../transport/boundBody';
import { HorizonTransportError } from '../transport/types';
import { continueFailErrorJson } from '../nodes/helpers/continueFailError';
import {
	throwHorizonNodeApiError,
	throwSignedSubmitNodeApiError,
} from '../nodes/helpers/nodeApiError';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	signedPayment,
	submitScenario,
	withFastSleep,
	type Answer,
} from './helpers/submitScenario';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

const LIMIT_8KB = 8 * 1024;
const FIVE_MB = 'x'.repeat(5 * 1024 * 1024);
const node = { name: 'Stellar Signer' } as never;

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');

function hugeBody(extra: Record<string, unknown> = {}) {
	return { ...extra, filler: FIVE_MB };
}

function caughtFrom(fn: () => unknown): Record<string, unknown> {
	try {
		fn();
	} catch (error) {
		return error as Record<string, unknown>;
	}
	throw new Error('expected a throw');
}

describe('bounding one response body', () => {
	it('returns a small body unchanged', () => {
		const body = { hash: 'aa', successful: true, ledger: 3 };
		expect(boundBody(body)).toBe(body);
		expect(boundBody('short text')).toBe('short text');
		expect(boundBody(undefined)).toBeUndefined();
	});

	it('cuts a large object to a short copy that keeps the outcome fields', () => {
		const body = hugeBody({
			hash: 'ab'.repeat(32),
			successful: false,
			ledger: 12,
			type: 'https://stellar.org/horizon-errors/transaction_failed',
			title: 'Transaction Failed',
			detail: 'd'.repeat(1000),
			extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } },
		});
		const out = boundBody(body) as Record<string, unknown>;
		expect(out.truncated).toBe(true);
		expect(out.bytes).toBe(size(body));
		expect(Buffer.byteLength(String(out.preview), 'utf8')).toBeLessThanOrEqual(1024);
		const kept = out.kept as Record<string, unknown>;
		expect(kept.hash).toBe('ab'.repeat(32));
		expect(kept.successful).toBe(false);
		expect(kept.ledger).toBe(12);
		expect(kept.title).toBe('Transaction Failed');
		expect(String(kept.type)).toContain('transaction_failed');
		expect(String(kept.detail).length).toBeLessThanOrEqual(256);
		expect(kept.extras).toEqual({
			result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] },
		});
		expect(size(out)).toBeLessThan(BODY_BOUND_BYTES + 1024);
	});

	it('cuts a large text body with no kept fields', () => {
		const out = boundBody(FIVE_MB) as Record<string, unknown>;
		expect(out.truncated).toBe(true);
		expect(out.kept).toBeUndefined();
		expect(size(out)).toBeLessThan(2048);
	});

	it('leaves an already bounded body unchanged, so it is not bounded twice', () => {
		const once = boundBody(hugeBody({ hash: 'aa' }));
		expect(boundBody(once)).toBe(once);
	});

	it('hides a secret seed that straddles the cut: no form of it is in the copy', () => {
		const seed = sdk.Keypair.random().secret();
		// The JSON text starts with {"note":" (9 characters); put the seed across 1024.
		const body = { note: `${'p'.repeat(1000)}${seed}${'q'.repeat(4000)}` };
		const out = boundBody(body) as Record<string, unknown>;
		const text = JSON.stringify(out);
		expect(text.includes(seed)).toBe(false);
		expect(text.toLowerCase().includes(seed.toLowerCase())).toBe(false);
		expect(text.includes(seed.slice(0, 20))).toBe(false);
		expect(text.toLowerCase().includes(seed.slice(0, 20).toLowerCase())).toBe(false);
	});
});

describe('every exit carries the bounded body', () => {
	it('a transport error stores the bounded copy', () => {
		const error = new HorizonTransportError('Horizon answer was not usable', {
			kind: 'invalid_horizon_response',
			statusCode: 200,
			body: hugeBody({ title: 'odd' }),
		});
		expect(size(error.body)).toBeLessThan(LIMIT_8KB);
		expect((error.body as Record<string, unknown>).truncated).toBe(true);
	});

	it('the Stop-mode error of a transport error stays small', () => {
		const error = new HorizonTransportError('x', { kind: 'server_error', statusCode: 500 });
		(error as unknown as { body: unknown }).body = hugeBody({ title: 'raw' });
		const thrown = caughtFrom(() => throwHorizonNodeApiError(node, error, 0));
		expect(size(thrown.errorResponse)).toBeLessThan(LIMIT_8KB);
	});

	it('the Stop-mode error after a sign keeps the envelope and bounds the body', () => {
		const thrown = caughtFrom(() =>
			throwSignedSubmitNodeApiError(
				node,
				'submit failed',
				'timeout',
				0,
				{ signedXdr: 'AAAA', hash: 'ab'.repeat(32) },
				{ submit: { kind: 'timeout', body: hugeBody() }, lookup: { transaction: hugeBody() } },
			),
		);
		const response = thrown.errorResponse as Record<string, unknown>;
		expect(size(response)).toBeLessThan(LIMIT_8KB);
		const body = response.body as Record<string, unknown>;
		expect(body.signedXdr).toBe('AAAA');
		expect(body.hash).toBe('ab'.repeat(32));
	});

	it('an error item bounds body and lookup.transaction at any depth', () => {
		const json = continueFailErrorJson('failed', {
			submit: { submit: { body: hugeBody() }, lookup: { transaction: hugeBody() } },
			lookup: { found: true, transaction: hugeBody() },
			body: hugeBody(),
		});
		expect(size(json)).toBeLessThan(LIMIT_8KB * 2);
		const details = json.details as Record<string, Record<string, Record<string, unknown>>>;
		expect(details.lookup!.transaction!.truncated).toBe(true);
		expect((details.body as unknown as Record<string, unknown>).truncated).toBe(true);
	});
});

type Path = 'signAndSubmit' | 'signWithSubmit' | 'submit';

async function runSigner(
	path: Path,
	continueOnFail: boolean,
	submit: (hash: string) => Answer,
	lookupAfterPost?: (hash: string) => Answer[],
) {
	const source = sdk.Keypair.random();
	let destination = sdk.Keypair.random().publicKey();
	let xdr: string;
	let hash: string;
	if (path === 'submit') {
		const p = signedPayment();
		xdr = p.xdr;
		hash = p.hash;
		destination = p.destination;
	} else {
		const u = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 300,
		});
		xdr = u.xdr;
		hash = u.hash;
	}
	const http = submitScenario({
		submit: submit(hash),
		lookupAfterPost: lookupAfterPost?.(hash),
		accounts: [destination],
	});
	const ctx = signerContext({
		operation: path === 'signWithSubmit' ? 'sign' : path,
		wallet: walletCredential(source, destination),
		items: [{ xdr }],
		httpRequest: http,
		continueOnFail,
		parameters: path === 'signWithSubmit' ? { submit: true } : {},
	});
	const outcome = await withFastSleep(() => new StellarSignerV1().execute.call(ctx as never)).then(
		(items) => ({ items, error: undefined as unknown }),
		(error: unknown) => ({ items: undefined, error: error as Record<string, unknown> }),
	);
	return { ...outcome, hash };
}

const PATHS: Path[] = ['signAndSubmit', 'signWithSubmit', 'submit'];

describe('Signer outputs with a huge Horizon answer', () => {
	it('a 200 answer with a huge title keeps the error text short', async () => {
		for (const continueOnFail of [false, true]) {
			const { items, error } = await runSigner('signAndSubmit', continueOnFail, () => ({
				statusCode: 200,
				body: { title: 't'.repeat(100_000) },
			}));
			const text = items
				? String((items[0]![0]!.json as Record<string, unknown>).error)
				: String(error!.message);
			expect(text).toMatch(/may have been paid/i);
			expect(text.length).toBeLessThan(2048);
		}
	});

	for (const path of PATHS) {
		it(`${path}: 504 with a 5 MB body, nothing found: the error item and the Stop error stay under 8 KB`, async () => {
			const answer = () => ({ statusCode: 504, body: hugeBody({ title: 'Timeout' }) });
			const cont = await runSigner(path, true, answer);
			expect(size(cont.items)).toBeLessThan(LIMIT_8KB);
			const stop = await runSigner(path, false, answer);
			expect(size(stop.error!.errorResponse)).toBeLessThan(LIMIT_8KB);
			expect(String(stop.error!.message)).toContain(stop.hash);
		});

		it(`${path}: 200 with a 5 MB junk body, payment found by lookup: the success item stays under 8 KB`, async () => {
			const { items, error } = await runSigner(
				path,
				false,
				() => ({ statusCode: 200, body: hugeBody() }),
				(hash) => [{ statusCode: 200, body: hugeBody({ hash, successful: true, ledger: 9 }) }],
			);
			expect(error).toBeUndefined();
			const json = items![0]![0]!.json as Record<string, unknown>;
			expect(size(json)).toBeLessThan(LIMIT_8KB);
			const result = (path === 'submit' ? json : json.submit) as Record<string, unknown>;
			const lookup = result.lookup as Record<string, unknown>;
			const transaction = lookup.transaction as Record<string, unknown>;
			expect(transaction.truncated).toBe(true);
			expect((transaction.kept as Record<string, unknown>).successful).toBe(true);
			expect(((result.submit as Record<string, unknown>).body as Record<string, unknown>).truncated).toBe(true);
		});

		it(`${path}: a 4 KB success answer with the right hash settles, with no hash mismatch, and its copy is bounded`, async () => {
			const { items, error, hash } = await runSigner(path, false, (h) => ({
				statusCode: 200,
				body: { hash: h, successful: true, ledger: 4, envelope_xdr: 'A'.repeat(4096) },
			}));
			expect(error).toBeUndefined();
			const json = items![0]![0]!.json as Record<string, unknown>;
			if (path === 'submit') expect(json.settled).toBe(true);
			else expect(json.submitted).toBe(true);
			const result = (path === 'submit' ? json : json.submit) as Record<string, unknown>;
			const body = (result.submit as Record<string, unknown>).body as Record<string, unknown>;
			expect(body.truncated).toBe(true);
			expect((body.kept as Record<string, unknown>).hash).toBe(hash);
		});

		it(`${path}: a 4 KB reject with result codes names the codes`, async () => {
			const { items } = await runSigner(path, true, () => ({
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: {
						result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] },
						result_xdr: 'B'.repeat(4096),
					},
				},
			}));
			const json = items![0]![0]!.json as Record<string, unknown>;
			expect(String(json.error)).toContain('op_underfunded');
			expect(size(json)).toBeLessThan(LIMIT_8KB);
		});

		it(`${path}: Continue On Fail, failed on the ledger with huge bodies: submit body and lookup record are bounded`, async () => {
			const { items } = await runSigner(
				path,
				true,
				() => ({ statusCode: 504, body: hugeBody() }),
				(hash) => [{ statusCode: 200, body: hugeBody({ hash, successful: false }) }],
			);
			const json = items![0]![0]!.json as Record<string, unknown>;
			expect(size(json)).toBeLessThan(LIMIT_8KB);
			const text = JSON.stringify(json);
			expect(text).not.toContain('x'.repeat(2000));
		});
	}
});
