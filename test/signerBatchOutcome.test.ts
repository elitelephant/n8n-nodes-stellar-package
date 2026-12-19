/**
 * Signer Sign batches: what a stop says, and which later items are still sent.
 *
 * - In Stop mode every error that ends the run after an item was paid names the
 *   paid hashes and says not to re-run them, whatever raised it (the Submit to
 *   Horizon value, the network check, the memo check, an expression error).
 * - Under Continue On Fail, an item that would submit and ends without using its
 *   sequence number (a reject not on the ledger, a 429, 403 or 415 answer,
 *   tx_bad_seq, tx_too_late, or an error before the submit) stops the later items:
 *   they are not sent, and their text names that item as the first unpaid one.
 *   A reject found on the ledger as failed used its sequence, so the batch goes on.
 *
 * Fake Horizon and a hand-made n8n context; keys are made in memory per test.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

vi.mock('n8n-workflow', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-workflow')>();
	// Lookups after an uncertain answer wait between tries; no real waiting here.
	// The compiled build (npm run test:dist) loads n8n-workflow through require and
	// still waits, so the uncertain cases below carry a longer timeout.
	return { ...actual, sleep: async () => {} };
});

/** Up to five lookups two seconds apart when the sleep is not replaced. */
const UNCERTAIN_TIMEOUT_MS = 30_000;

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	batchHorizon,
	failedRecord,
	paymentBatch,
	rejectAnswer,
	statusAnswer,
	type BatchHorizonOpts,
	type HorizonAnswer,
} from './helpers/batchHorizon';
import { TESTNET_PASSPHRASE, walletCredential } from './helpers/signerContext';

type Json = Record<string, unknown>;

function setup(count: number) {
	const source = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	const batch = paymentBatch({ source, destination, count, passphrase: TESTNET_PASSPHRASE });
	return { source, destination, batch, wallet: walletCredential(source, destination) };
}

function context(opts: {
	operation: 'sign' | 'signAndSubmit';
	wallet: Json;
	xdrs: string[];
	http: (req: Json) => Promise<unknown>;
	continueOnFail: boolean;
	/** Submit to Horizon per item (Sign only); default true. */
	submit?: (i: number) => unknown;
	/** Make the Transaction XDR read of these items throw (an expression error). */
	xdrThrowsOn?: number[];
}) {
	return {
		getInputData: () => opts.xdrs.map(() => ({ json: {} })),
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			if (name === 'operation') return opts.operation;
			if (name === 'transactionXdr') {
				if ((opts.xdrThrowsOn ?? []).includes(i)) {
					throw new Error(`invalid syntax [item ${i}]`);
				}
				return opts.xdrs[i];
			}
			if (name === 'submit') return opts.submit ? opts.submit(i) : true;
			return fallback;
		},
		getCredentials: async () => opts.wallet,
		getNode: () => ({ name: 'Stellar Signer' }),
		isToolExecution: () => false,
		continueOnFail: () => opts.continueOnFail,
		helpers: { httpRequest: opts.http },
	};
}

async function run(ctx: ReturnType<typeof context>): Promise<Json[]> {
	const out = await new StellarSignerV1().execute.call(ctx as never);
	return out[0]!.map((item) => item.json as Json);
}

async function runStop(ctx: ReturnType<typeof context>): Promise<Error & Json> {
	try {
		await new StellarSignerV1().execute.call(ctx as never);
	} catch (error) {
		return error as Error & Json;
	}
	throw new Error('expected the run to stop with an error');
}

const details = (item: Json): Json => (item.details as Json | undefined) ?? {};

function horizon(s: ReturnType<typeof setup>, extra: Partial<BatchHorizonOpts> = {}) {
	return batchHorizon({ passphrase: TESTNET_PASSPHRASE, accounts: [s.destination], ...extra });
}

describe('Stop mode: every stop after a paid item names the paid hashes', () => {
	it('a Submit to Horizon value that is not true or false on item 1 names item 0 hash and posts nothing more', async () => {
		const s = setup(2);
		const http = horizon(s);
		const error = await runStop(
			context({
				operation: 'sign',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: false,
				submit: (i) => (i === 0 ? true : 'maybe'),
			}),
		);
		expect(error.message).toContain(s.batch[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
		expect(error.message).not.toContain('maybe');
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
	});

	it('the Horizon network check failing on item 1 (HTTP 503) names item 0 hash', async () => {
		const s = setup(2);
		const http = horizon(s, { rootFailOn: [2] });
		const error = await runStop(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: false,
			}),
		);
		expect(error.message).toContain(s.batch[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
		// The upstream text and the paid hashes read as two sentences.
		expect(error.message).toMatch(/\. 1 earlier item\(s\) in this run were already submitted/);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
	});

	it('the memo check timing out on item 1 names item 0 hash', async () => {
		const s = setup(2);
		const http = horizon(s, { accountTimeoutOn: [2] });
		const error = await runStop(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: false,
			}),
		);
		expect(error.message).toContain(s.batch[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
	});

	it('an expression error on item 1 names item 0 hash and keeps the item index', async () => {
		const s = setup(2);
		const http = horizon(s);
		const error = await runStop(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: false,
				xdrThrowsOn: [1],
			}),
		);
		expect(error.message).toContain(s.batch[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
		expect((error.context as Json | undefined)?.itemIndex).toBe(1);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
	});

	it('a reject on item 1 names item 0 hash once', async () => {
		const s = setup(2);
		const http = horizon(s, { posts: [undefined, rejectAnswer('tx_insufficient_fee')] });
		const error = await runStop(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: false,
			}),
		);
		expect(error.message).toContain(s.batch[0]!.hash);
		expect(error.message.split('already submitted').length - 1).toBe(1);
		expect(error.constructor.name).toBe('NodeApiError');
	});

	it('under 15 seconds left on item 1 refuses before signing, names item 0 hash, and posts nothing more', async () => {
		const source = sdk.Keypair.random();
		const destination = sdk.Keypair.random().publicKey();
		const now = Math.floor(Date.now() / 1000);
		const [first] = paymentBatch({ source, destination, count: 1, passphrase: TESTNET_PASSPHRASE });
		const [short] = paymentBatch({
			source,
			destination,
			count: 1,
			passphrase: TESTNET_PASSPHRASE,
			firstSequence: 11,
			maxTime: now + 5,
		});
		const http = batchHorizon({ passphrase: TESTNET_PASSPHRASE, accounts: [destination] });
		const error = await runStop(
			context({
				operation: 'signAndSubmit',
				wallet: walletCredential(source, destination),
				xdrs: [first!.xdr, short!.xdr],
				http,
				continueOnFail: false,
			}),
		);
		expect(error.message).toMatch(/Remaining time window/);
		expect(error.message).toContain(first!.hash);
		expect(http.postedHashes()).toEqual([first!.hash]);
	});
});

describe('Continue On Fail: a value that is not true or false is one refused item', () => {
	it('item 1 becomes an error item marked refused, not a stop of the run', async () => {
		const s = setup(2);
		const http = horizon(s);
		const items = await run(
			context({
				operation: 'sign',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
				submit: (i) => (i === 0 ? true : 'maybe'),
			}),
		);
		expect(items).toHaveLength(2);
		expect(items[0]!.submitted).toBe(true);
		expect(items[1]!.error).toMatch(/Submit to Horizon/);
		expect(details(items[1]!).refused).toBe(true);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
	});
});

const NOT_SENT: Array<{ label: string; answer: HorizonAnswer; kind: string; lookup: boolean }> = [
	{ label: 'HTTP 429', answer: statusAnswer(429, 'Rate Limit Exceeded'), kind: 'rate_limited', lookup: false },
	{ label: 'HTTP 403', answer: statusAnswer(403, 'Forbidden'), kind: 'submission_disabled', lookup: false },
	{ label: 'HTTP 415', answer: statusAnswer(415, 'Unsupported Media Type'), kind: 'unsupported_media_type', lookup: false },
	{ label: 'tx_too_late', answer: rejectAnswer('tx_too_late'), kind: 'tx_too_late', lookup: true },
	{ label: 'tx_bad_seq', answer: rejectAnswer('tx_bad_seq'), kind: 'tx_bad_seq', lookup: true },
];

describe('Continue On Fail: an item that did not use its sequence stops the later items', () => {
	for (const row of NOT_SENT) {
		it(`item 1 answered ${row.label}: item 2 is not sent and its text names index 1`, async () => {
			const s = setup(3);
			const http = horizon(s, { posts: [undefined, row.answer] });
			const items = await run(
				context({
					operation: 'signAndSubmit',
					wallet: s.wallet,
					xdrs: s.batch.map((b) => b.xdr),
					http,
					continueOnFail: true,
				}),
			);
			expect(items).toHaveLength(3);
			expect(items[0]!.submitted).toBe(true);
			expect(details(items[1]!).kind).toBe(row.kind);
			expect(http.postedHashes()).toEqual([s.batch[0]!.hash, s.batch[1]!.hash]);
			const abort = String(items[2]!.error);
			expect(abort).toMatch(/0-based index 1\b/);
			expect(abort).not.toMatch(/index 2\b/);
			expect(abort).toContain(s.batch[0]!.hash);
			expect(abort).not.toMatch(/may have been paid/i);
			expect(details(items[2]!).submitted).toBe(false);
			if (!row.lookup) {
				// The answer is final: no lookup of item 1's hash after its POST.
				expect(http.lookupsAfterPost(s.batch[1]!.hash)).toHaveLength(0);
			}
		}, UNCERTAIN_TIMEOUT_MS);
	}

	it('item 1 rejected (tx_failed) and not on the ledger: item 2 is not sent, the text names index 1', async () => {
		const s = setup(3);
		const http = horizon(s, { posts: [undefined, rejectAnswer('tx_failed', ['op_underfunded'])] });
		const items = await run(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
			}),
		);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash, s.batch[1]!.hash]);
		expect(http.lookupsAfterPost(s.batch[1]!.hash)).toHaveLength(1);
		expect(String(items[1]!.error)).toMatch(/op_underfunded/);
		expect(String(items[2]!.error)).toMatch(/0-based index 1\b/);
		expect(details(items[2]!).kind).toBe('batch_aborted_seq_gap');
	});

	it('item 1 rejected (tx_failed) but found on the ledger as failed: item 2 is still sent', async () => {
		const s = setup(3);
		const http = horizon(s, {
			posts: [undefined, rejectAnswer('tx_failed', ['op_underfunded'])],
			ledger: { [s.batch[1]!.hash]: failedRecord(s.batch[1]!.hash) },
		});
		const items = await run(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
			}),
		);
		expect(http.postedHashes()).toEqual(s.batch.map((b) => b.hash));
		expect(details(items[1]!).failedOnLedger).toBe(true);
		// The text keeps Horizon's result codes and the hash.
		expect(String(items[1]!.error)).toMatch(/tx_failed; op_underfunded/);
		expect(String(items[1]!.error)).toContain(s.batch[1]!.hash);
		expect(items[2]!.submitted).toBe(true);
	});

	it('item 1 uncertain (HTTP 504, lookup misses): the batch goes on, item 1 may have been paid', async () => {
		const s = setup(3);
		const http = horizon(s, { posts: [undefined, statusAnswer(504, 'Gateway Timeout')] });
		const items = await run(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
			}),
		);
		expect(details(items[1]!).outcomeUnknown).toBe(true);
		expect(http.postedHashes()).toEqual(s.batch.map((b) => b.hash));
	}, UNCERTAIN_TIMEOUT_MS);

	it('an expression error on item 1 before its submit: item 2 is not sent, the text names index 1', async () => {
		const s = setup(3);
		const http = horizon(s);
		const items = await run(
			context({
				operation: 'signAndSubmit',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
				xdrThrowsOn: [1],
			}),
		);
		expect(items).toHaveLength(3);
		expect(items[0]!.submitted).toBe(true);
		expect(String(items[1]!.error)).toMatch(/invalid syntax/);
		expect(details(items[1]!).refused).toBe(true);
		expect(http.postedHashes()).toEqual([s.batch[0]!.hash]);
		const abort = String(items[2]!.error);
		expect(abort).toMatch(/0-based index 1\b/);
		expect(abort).toContain(s.batch[0]!.hash);
	});

	it('control: the same expression error with Submit to Horizon off lets item 2 run', async () => {
		const s = setup(3);
		const http = horizon(s);
		const items = await run(
			context({
				operation: 'sign',
				wallet: s.wallet,
				xdrs: s.batch.map((b) => b.xdr),
				http,
				continueOnFail: true,
				submit: () => false,
				xdrThrowsOn: [1],
			}),
		);
		expect(String(items[1]!.error)).toMatch(/invalid syntax/);
		expect(typeof items[2]!.signedXdr).toBe('string');
		expect(http.posts()).toHaveLength(0);
	});
});
