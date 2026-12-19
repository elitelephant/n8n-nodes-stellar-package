/**
 * Signer Submit batches of already-signed envelopes.
 *
 * - In Stop mode a stop after a settled item names the settled hashes and says
 *   not to re-run them (a reject, an unreadable envelope).
 * - Under Continue On Fail, an envelope that ends without using its sequence
 *   number (a reject not on the ledger, a 429, 403 or 415 answer) stops the later
 *   envelopes from the same source account; envelopes from other accounts go on.
 *
 * Fake Horizon only (no n8n, no Testnet). Keys are made in memory per test.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

vi.mock('n8n-workflow', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-workflow')>();
	return { ...actual, sleep: async () => {} };
});

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	batchHorizon,
	failedRecord,
	paymentBatch,
	rejectAnswer,
	signedBatch,
	statusAnswer,
	type BatchHorizonOpts,
} from './helpers/batchHorizon';
import { TESTNET_PASSPHRASE } from './helpers/signerContext';

type Json = Record<string, unknown>;

function envelopes() {
	const a = sdk.Keypair.random();
	const b = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	const fromA = signedBatch(
		a,
		paymentBatch({ source: a, destination, count: 2, passphrase: TESTNET_PASSPHRASE }),
		TESTNET_PASSPHRASE,
	);
	const fromB = signedBatch(
		b,
		paymentBatch({ source: b, destination, count: 1, passphrase: TESTNET_PASSPHRASE }),
		TESTNET_PASSPHRASE,
	);
	// Item 0 and 1 from account A (consecutive sequences), item 2 from account B.
	return { destination, items: [fromA[0]!, fromA[1]!, fromB[0]!] };
}

function context(xdrs: string[], http: (req: Json) => Promise<unknown>, continueOnFail: boolean) {
	return {
		getInputData: () => xdrs.map(() => ({ json: {} })),
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			if (name === 'operation') return 'submit';
			if (name === 'transactionXdr') return xdrs[i];
			if (name === 'transactionHash') return '';
			return fallback;
		},
		getCredentials: async () => ({
			horizonUrl: 'https://horizon-testnet.stellar.org',
			networkPassphrase: TESTNET_PASSPHRASE,
		}),
		getNode: () => ({ name: 'Stellar Signer' }),
		isToolExecution: () => false,
		continueOnFail: () => continueOnFail,
		helpers: { httpRequest: http },
	};
}

const details = (item: Json): Json => (item.details as Json | undefined) ?? {};

async function runStop(ctx: ReturnType<typeof context>): Promise<Error> {
	try {
		await new StellarSignerV1().execute.call(ctx as never);
	} catch (error) {
		return error as Error;
	}
	throw new Error('expected the run to stop with an error');
}

function horizon(e: { destination: string }, extra: Partial<BatchHorizonOpts>) {
	return batchHorizon({ passphrase: TESTNET_PASSPHRASE, accounts: [e.destination], ...extra });
}

describe('Submit, Stop mode: a stop after a settled item names its hash', () => {
	it('item 1 rejected: the stop names item 0 hash and says not to re-run it', async () => {
		const e = envelopes();
		const http = horizon(e, { posts: [undefined, rejectAnswer('tx_insufficient_fee')] });
		const error = await runStop(context(e.items.slice(0, 2).map((x) => x.xdr), http, false));
		expect(error.message).toMatch(/tx_insufficient_fee/);
		expect(error.message).toContain(e.items[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
	});

	it('item 1 is not a readable envelope: the stop names item 0 hash', async () => {
		const e = envelopes();
		const http = horizon(e, {});
		const error = await runStop(context([e.items[0]!.xdr, 'not-an-envelope'], http, false));
		expect(error.message).toContain(e.items[0]!.hash);
		expect(error.message).toMatch(/do not rebuild or re-run/i);
	});
});

describe('Submit, Continue On Fail: an envelope that did not use its sequence stops later ones from its account', () => {
	it('item 0 rejected and not on the ledger: item 1 (same account) is not sent, item 2 (other account) is', async () => {
		const e = envelopes();
		const http = horizon(e, { posts: [rejectAnswer('tx_failed', ['op_underfunded'])] });
		const out = await new StellarSignerV1().execute.call(
			context(e.items.map((x) => x.xdr), http, true) as never,
		);
		const items = out[0]!.map((x) => x.json as Json);
		expect(items).toHaveLength(3);
		expect(http.postedHashes()).toEqual([e.items[0]!.hash, e.items[2]!.hash]);
		expect(http.lookupsAfterPost(e.items[0]!.hash)).toHaveLength(1);
		expect(String(items[1]!.error)).toMatch(/0-based index 0\b/);
		expect(details(items[1]!).kind).toBe('batch_aborted_seq_gap');
		expect(details(items[1]!).submitted).toBe(false);
		expect(String(items[1]!.error)).not.toMatch(/may have been paid/i);
		expect(items[2]!.settled).toBe(true);
	});

	it('item 0 rejected but on the ledger as failed: item 1 is still sent', async () => {
		const e = envelopes();
		const http = horizon(e, {
			posts: [rejectAnswer('tx_failed', ['op_underfunded'])],
			ledger: { [e.items[0]!.hash]: failedRecord(e.items[0]!.hash) },
		});
		const out = await new StellarSignerV1().execute.call(
			context(e.items.map((x) => x.xdr), http, true) as never,
		);
		const items = out[0]!.map((x) => x.json as Json);
		expect(details(items[0]!).failedOnLedger).toBe(true);
		expect(http.postedHashes()).toEqual(e.items.map((x) => x.hash));
	});

	it('item 0 answered HTTP 429: item 1 is not sent, no lookup of item 0 after its POST', async () => {
		const e = envelopes();
		const http = horizon(e, { posts: [statusAnswer(429, 'Rate Limit Exceeded')] });
		const out = await new StellarSignerV1().execute.call(
			context(e.items.map((x) => x.xdr), http, true) as never,
		);
		const items = out[0]!.map((x) => x.json as Json);
		expect(details(items[0]!).kind).toBe('rate_limited');
		expect(http.postedHashes()).toEqual([e.items[0]!.hash, e.items[2]!.hash]);
		expect(http.lookupsAfterPost(e.items[0]!.hash)).toHaveLength(0);
		expect(String(items[1]!.error)).toMatch(/0-based index 0\b/);
	});
});
