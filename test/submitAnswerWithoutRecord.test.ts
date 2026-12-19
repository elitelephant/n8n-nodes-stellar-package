/**
 * A submit answer that is not a Horizon transaction record for this envelope is
 * uncertain: the payment may have landed, so the hash lookup runs and no text
 * says "Nothing was paid". Covers HTTP 200 bodies that are not a record (empty,
 * HTML, a list page, a pending status, no hash, successful false), a 200 that
 * names another transaction's hash, a redirect answer, a 400 without Horizon
 * result codes, and the same answers for a fee-bump envelope through Submit.
 */
import { describe, expect, it } from 'vitest';

import { HorizonTransport } from '../transport/horizonTransport';
import { FINAL_SUBMIT_KINDS, UNCERTAIN_SUBMIT_KINDS } from '../transport/types';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	HORIZON,
	PASSPHRASE,
	errorText,
	signedFeeBump,
	signedPayment,
	submitScenario,
	withFastSleep,
	type Answer,
} from './helpers/submitScenario';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';
import * as sdk from '@stellar/stellar-sdk/base';

const classifier = new HorizonTransport({ httpRequest: async () => ({}), horizonUrl: HORIZON });

const LIST_PAGE = {
	_links: { self: { href: 'https://horizon/transactions' } },
	_embedded: { records: [{ hash: 'ab'.repeat(32), successful: true, ledger: 1 }] },
};

const NOT_A_RECORD_200: Array<{ name: string; body: unknown }> = [
	{ name: 'empty text', body: '' },
	{ name: 'HTML page', body: '<html><body>gateway</body></html>' },
	{ name: 'empty object', body: {} },
	{ name: 'null', body: null },
	{ name: 'array', body: [] },
	{ name: 'pending status', body: { status: 'PENDING' } },
	{ name: 'list page', body: LIST_PAGE },
	{ name: 'successful true without hash', body: { successful: true } },
	{ name: 'successful true with empty hash', body: { successful: true, hash: '' } },
	{ name: 'successful true with a non-text hash', body: { successful: true, hash: 7 } },
	{ name: 'successful as text', body: { successful: 'true', hash: 'aa' } },
	{ name: 'hash without successful', body: { hash: 'aa' } },
	{ name: 'successful false', body: { successful: false, hash: 'aa' } },
];

describe('classifying a submit answer that is not a transaction record', () => {
	for (const c of NOT_A_RECORD_200) {
		it(`HTTP 200 ${c.name} is uncertain (unknown), never a final reject or a success`, () => {
			const o = classifier.classifySubmitResponse(200, c.body);
			expect(o.kind).toBe('unknown');
			expect(UNCERTAIN_SUBMIT_KINDS.includes(o.kind)).toBe(true);
			expect(o.message).toMatch(/HTTP 200 but not with a transaction record/i);
			expect(o.message).not.toMatch(/nothing was paid/i);
		});
	}

	it('HTTP 200 with successful true and a hash is still a success', () => {
		const o = classifier.classifySubmitResponse(200, { successful: true, hash: 'aa' });
		expect(o.kind).toBe('success');
	});

	for (const status of [301, 302, 303, 307, 308]) {
		it(`a redirect answer (HTTP ${status}) to the submit is uncertain`, () => {
			const o = classifier.classifySubmitResponse(status, { _links: {} });
			expect(o.kind).toBe('unknown');
		});
	}

	const NO_CODES_400: Array<{ name: string; body: unknown }> = [
		{ name: 'HTML page', body: '<html>Bad Request</html>' },
		{ name: 'empty object', body: {} },
		{ name: 'async error status', body: { tx_status: 'ERROR' } },
		{ name: 'problem without result codes', body: { type: 'bad_request', title: 'Bad Request' } },
	];
	for (const c of NO_CODES_400) {
		it(`HTTP 400 ${c.name} without Horizon result codes is uncertain`, () => {
			const o = classifier.classifySubmitResponse(400, c.body);
			expect(o.kind).toBe('unknown');
			expect(o.message).not.toMatch(/nothing was paid/i);
		});
	}

	it('HTTP 400 with Horizon result codes stays a final reject', () => {
		const o = classifier.classifySubmitResponse(400, {
			title: 'Transaction Failed',
			extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } },
		});
		expect(o.kind).toBe('transaction_failed');
		expect(FINAL_SUBMIT_KINDS.includes(o.kind)).toBe(true);
	});

	it('HTTP 400 marked malformed stays a final reject', () => {
		const o = classifier.classifySubmitResponse(400, { title: 'Transaction Malformed' });
		expect(o.kind).toBe('transaction_malformed');
	});
});

function transportFor(http: ReturnType<typeof submitScenario>) {
	return new HorizonTransport({
		httpRequest: http as never,
		horizonUrl: HORIZON,
		lookupAttempts: 2,
		lookupDelayMs: 0,
	});
}

const found = (hash: string, successful = true): Answer => ({
	statusCode: 200,
	body: { hash, successful, ledger: 77 },
});

describe('submit and resolve after an answer that is not a transaction record', () => {
	for (const c of NOT_A_RECORD_200) {
		it(`HTTP 200 ${c.name}: the lookup runs and settles when the payment is on the ledger`, async () => {
			const p = signedPayment();
			const http = submitScenario({
				submit: { statusCode: 200, body: c.body },
				lookupAfterPost: [found(p.hash)],
			});
			const result = await transportFor(http).submitAndResolve(p.xdr, {
				networkPassphrase: PASSPHRASE,
				skipMemoRequiredCheck: true,
			});
			expect(result.submit.kind).toBe('unknown');
			expect(http.lookupsAfterPost(p.hash).length).toBeGreaterThanOrEqual(1);
			expect(result.settled).toBe(true);
		});
	}

	it('HTTP 200 HTML and no record on the ledger: uncertain, not settled', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: { statusCode: 200, body: '<html></html>' } });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(result.settled).toBe(false);
		expect(http.lookupsAfterPost(p.hash).length).toBe(2);
	});

	it('a 200 success that names another transaction hash runs the lookup and never throws a hash mismatch', async () => {
		const p = signedPayment();
		const foreign = 'cd'.repeat(32);
		const http = submitScenario({
			submit: { statusCode: 200, body: { successful: true, hash: foreign, ledger: 3 } },
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(result.settled).toBe(false);
		expect(http.lookupsAfterPost(p.hash).length).toBeGreaterThanOrEqual(1);
		expect(result.submit.message).toContain(foreign);
		expect(result.submit.message).toContain(p.hash);
		expect(result.submit.message).toMatch(/network passphrase/i);
	});

	it('a 200 success that names another hash settles by lookup when our hash is on the ledger', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: { statusCode: 200, body: { successful: true, hash: 'cd'.repeat(32) } },
			lookupAfterPost: [found(p.hash)],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(result.settled).toBe(true);
	});

	for (const status of [301, 307]) {
		it(`a redirect answer (HTTP ${status}) to the submit runs the lookup`, async () => {
			const p = signedPayment();
			const http = submitScenario({ submit: { statusCode: status, body: LIST_PAGE } });
			const result = await transportFor(http).submitAndResolve(p.xdr, {
				networkPassphrase: PASSPHRASE,
				skipMemoRequiredCheck: true,
			});
			expect(result.submit.kind).toBe('unknown');
			expect(result.settled).toBe(false);
			expect(http.lookupsAfterPost(p.hash).length).toBeGreaterThanOrEqual(1);
		});
	}

	it('a 400 without result codes runs the lookup', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: { statusCode: 400, body: '<html>Bad Request</html>' } });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(http.lookupsAfterPost(p.hash).length).toBeGreaterThanOrEqual(1);
	});

	it('a fee-bump envelope answered with 200 HTML settles by the lookup of its inner hash', async () => {
		const fb = signedFeeBump();
		const http = submitScenario({
			submit: { statusCode: 200, body: '<html></html>' },
			lookupAfterPost: [
				{
					statusCode: 200,
					body: {
						hash: fb.outerHash,
						successful: true,
						inner_transaction: { hash: fb.innerHash },
					},
				},
			],
		});
		const result = await transportFor(http).submitAndResolve(fb.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(http.lookupsAfterPost(fb.innerHash).length).toBeGreaterThanOrEqual(1);
		expect(result.settled).toBe(true);
	});
});

type Path = 'signAndSubmit' | 'signWithSubmit' | 'submit';
const PATHS: Path[] = ['signAndSubmit', 'signWithSubmit', 'submit'];

/** Run the Signer on one envelope against a scripted Horizon. */
async function runSigner(
	path: Path,
	continueOnFail: boolean,
	answers: { submit: Answer; lookupAfterPost?: Answer[] },
	opts: { feeBump?: boolean } = {},
) {
	const source = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	let xdr: string;
	let lookupHash: string;
	let payee = destination;
	if (path === 'submit') {
		if (opts.feeBump) {
			const fb = signedFeeBump();
			xdr = fb.xdr;
			lookupHash = fb.innerHash;
			payee = fb.destination;
		} else {
			const p = signedPayment();
			xdr = p.xdr;
			lookupHash = p.hash;
			payee = p.destination;
		}
	} else {
		const u = unsignedPayment({
			source,
			destination,
			maxTime: Math.floor(Date.now() / 1000) + 300,
		});
		xdr = u.xdr;
		lookupHash = u.hash;
	}
	const lookupAfterPost = (answers.lookupAfterPost ?? []).map((a) =>
		a.statusCode === 200 && (a.body as { hash?: string }).hash === 'OURS'
			? { ...a, body: { ...(a.body as object), hash: lookupHash } }
			: a,
	);
	const http = submitScenario({
		submit: answers.submit,
		lookupAfterPost: lookupAfterPost.length > 0 ? lookupAfterPost : undefined,
		accounts: [payee],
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
		(error: unknown) => ({ items: undefined, error }),
	);
	return { ...outcome, http, lookupHash };
}

describe('Signer texts after a submit answer that is not a transaction record', () => {
	for (const path of PATHS) {
		for (const continueOnFail of [false, true]) {
			const mode = continueOnFail ? 'Continue On Fail' : 'Stop';
			it(`${path}, ${mode}: HTTP 200 HTML and no record found says may have been paid, never Nothing was paid`, async () => {
				const { items, error, lookupHash } = await runSigner(path, continueOnFail, {
					submit: { statusCode: 200, body: '<html>proxy</html>' },
				});
				if (continueOnFail) {
					const json = items![0]![0]!.json as Record<string, unknown>;
					const details = json.details as Record<string, unknown>;
					expect(String(json.error)).toMatch(/may have been paid/i);
					expect(String(json.error)).not.toMatch(/nothing was paid/i);
					expect(String(json.error)).toContain(lookupHash);
					expect(details.kind).toBe('unknown');
					if (path !== 'submit') {
						expect(details.submitted).toBeNull();
						expect(details.outcomeUnknown).toBe(true);
					}
				} else {
					const text = errorText(error);
					expect(text).toMatch(/may have been paid/i);
					expect(text).not.toMatch(/nothing was paid/i);
					expect(text).toContain(lookupHash);
				}
			});

			it(`${path}, ${mode}: a 200 naming another hash, no record found, names both hashes and never throws a hash mismatch`, async () => {
				const foreign = 'cd'.repeat(32);
				const { items, error, lookupHash } = await runSigner(path, continueOnFail, {
					submit: { statusCode: 200, body: { successful: true, hash: foreign } },
				});
				const text = continueOnFail
					? String((items![0]![0]!.json as Record<string, unknown>).error)
					: errorText(error);
				expect(text).toMatch(/may have been paid/i);
				expect(text).toContain(foreign);
				expect(text).toContain(lookupHash);
				expect(text).not.toMatch(/nothing was paid/i);
				if (!continueOnFail) {
					expect((error as { description?: string }).description ?? '').not.toMatch(
						/hash_mismatch/,
					);
				} else {
					const details = (items![0]![0]!.json as Record<string, unknown>).details as Record<
						string,
						unknown
					>;
					expect(details.kind).not.toBe('hash_mismatch');
				}
			});
		}

		it(`${path}: HTTP 200 HTML and the payment found on the ledger gives a success item`, async () => {
			const { items, error } = await runSigner(path, false, {
				submit: { statusCode: 200, body: '<html>proxy</html>' },
				lookupAfterPost: [{ statusCode: 200, body: { hash: 'OURS', successful: true, ledger: 5 } }],
			});
			expect(error).toBeUndefined();
			const json = items![0]![0]!.json as Record<string, unknown>;
			expect(json.error).toBeUndefined();
			if (path === 'submit') expect(json.settled).toBe(true);
			else expect(json.submitted).toBe(true);
		});

		it(`${path}: a 400 without result codes says may have been paid, never Nothing was paid`, async () => {
			const { items } = await runSigner(path, true, {
				submit: { statusCode: 400, body: '<html>Bad Request</html>' },
			});
			const json = items![0]![0]!.json as Record<string, unknown>;
			expect(String(json.error)).toMatch(/may have been paid/i);
			expect(String(json.error)).not.toMatch(/nothing was paid/i);
		});
	}

	it('Submit of a fee-bump envelope answered with 200 HTML never says Nothing was paid and settles by lookup', async () => {
		const notFound = await runSigner(
			'submit',
			true,
			{ submit: { statusCode: 200, body: '<html></html>' } },
			{ feeBump: true },
		);
		const json = notFound.items![0]![0]!.json as Record<string, unknown>;
		expect(String(json.error)).toMatch(/may have been paid/i);
		expect(String(json.error)).not.toMatch(/nothing was paid/i);
		expect(notFound.http.lookupsAfterPost(notFound.lookupHash).length).toBeGreaterThanOrEqual(1);

		const landed = await runSigner(
			'submit',
			false,
			{
				submit: { statusCode: 200, body: '<html></html>' },
				lookupAfterPost: [{ statusCode: 200, body: { hash: 'OURS', successful: true } }],
			},
			{ feeBump: true },
		);
		expect((landed.items![0]![0]!.json as Record<string, unknown>).settled).toBe(true);
	});

	it('a 400 with result codes still says Nothing was paid and names the codes', async () => {
		const { items } = await runSigner('signAndSubmit', true, {
			submit: {
				statusCode: 400,
				body: {
					title: 'Transaction Failed',
					extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } },
				},
			},
		});
		const json = items![0]![0]!.json as Record<string, unknown>;
		expect(String(json.error)).toMatch(/nothing was paid/i);
		expect(String(json.error)).toContain('op_underfunded');
	});
});
