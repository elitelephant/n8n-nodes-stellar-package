/**
 * A transaction the ledger lookup finds as failed is a definitive outcome: the
 * payment did not happen. The Signer says so for Sign and Submit, Sign with the
 * Submit toggle and Submit, with submitted false and no "may have been paid".
 * Also the optional lookup after a definitive reject (off by default).
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { HorizonTransport } from '../transport/horizonTransport';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	HORIZON,
	PASSPHRASE,
	errorText,
	signedPayment,
	submitScenario,
	withFastSleep,
	type Answer,
} from './helpers/submitScenario';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

function transportFor(http: ReturnType<typeof submitScenario>) {
	return new HorizonTransport({
		httpRequest: http as never,
		horizonUrl: HORIZON,
		lookupAttempts: 2,
		lookupDelayMs: 0,
	});
}

const failedRecord = (hash: string): Answer => ({
	statusCode: 200,
	body: { hash, successful: false, ledger: 88, fee_charged: '100' },
});

const TX_FAILED_400: Answer = {
	statusCode: 400,
	body: {
		title: 'Transaction Failed',
		extras: { result_codes: { transaction: 'tx_failed', operations: ['op_underfunded'] } },
	},
};

describe('ledger lookup after an uncertain submit finds the transaction failed', () => {
	it('504 then a failed record on the ledger: failedOnLedger, not settled', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: { statusCode: 504, body: { title: 'Timeout' } },
			lookupAfterPost: [failedRecord(p.hash)],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('timeout');
		expect(result.settled).toBe(false);
		expect(result.failedOnLedger).toBe(true);
	});

	it('a found record without a successful field is not taken as failed', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: { statusCode: 504, body: {} },
			lookupAfterPost: [{ statusCode: 200, body: { hash: p.hash, ledger: 1 } }],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.failedOnLedger).toBeFalsy();
		expect(result.settled).toBe(false);
	});

	it('a failed record of another transaction is not taken as ours', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: { statusCode: 504, body: {} },
			lookupAfterPost: [failedRecord('ee'.repeat(32))],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.failedOnLedger).toBeFalsy();
	});
});

describe('optional lookup after a definitive reject', () => {
	it('is off by default: no lookup after a 400 with result codes', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: TX_FAILED_400, lookupAfterPost: [failedRecord(p.hash)] });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
		});
		expect(result.submit.kind).toBe('transaction_failed');
		expect(http.lookupsAfterPost().length).toBe(0);
		expect(result.failedOnLedger).toBeUndefined();
		expect(result.notOnLedger).toBeUndefined();
	});

	it('found failed on the ledger gives failedOnLedger (the sequence was used)', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: TX_FAILED_400, lookupAfterPost: [failedRecord(p.hash)] });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(http.lookupsAfterPost(p.hash).length).toBe(1);
		expect(result.submit.kind).toBe('transaction_failed');
		expect(result.failedOnLedger).toBe(true);
		expect(result.notOnLedger).toBeFalsy();
		expect(result.settled).toBe(false);
	});

	it('not found (404) gives notOnLedger', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: TX_FAILED_400 });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(http.lookupsAfterPost(p.hash).length).toBe(1);
		expect(result.notOnLedger).toBe(true);
		expect(result.failedOnLedger).toBeFalsy();
	});

	it('a found record with another hash gives notOnLedger (identity check)', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: TX_FAILED_400,
			lookupAfterPost: [failedRecord('ab'.repeat(32))],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(result.notOnLedger).toBe(true);
		expect(result.failedOnLedger).toBeFalsy();
	});

	it('a malformed reject also runs the one lookup', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: { statusCode: 400, body: { title: 'Transaction Malformed' } },
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(http.lookupsAfterPost(p.hash).length).toBe(1);
		expect(result.notOnLedger).toBe(true);
	});

	it('a successful record after a reject is uncertain, never nothing paid', async () => {
		const p = signedPayment();
		const http = submitScenario({
			submit: TX_FAILED_400,
			lookupAfterPost: [{ statusCode: 200, body: { hash: p.hash, successful: true } }],
		});
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(result.submit.kind).toBe('unknown');
		expect(result.notOnLedger).toBeFalsy();
		expect(result.failedOnLedger).toBeFalsy();
		expect(result.settled).toBe(false);
		expect(result.submit.message).toContain(p.hash);
	});

	it('other final kinds (429) run no lookup even when the option is on', async () => {
		const p = signedPayment();
		const http = submitScenario({ submit: { statusCode: 429, body: {} } });
		const result = await transportFor(http).submitAndResolve(p.xdr, {
			networkPassphrase: PASSPHRASE,
			skipMemoRequiredCheck: true,
			lookupAfterReject: true,
		});
		expect(result.submit.kind).toBe('rate_limited');
		expect(http.lookupsAfterPost().length).toBe(0);
	});
});

type Path = 'signAndSubmit' | 'signWithSubmit' | 'submit';

async function runSigner(path: Path, continueOnFail: boolean) {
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
		submit: { statusCode: 504, body: { title: 'Timeout' } },
		lookupAfterPost: [failedRecord(hash)],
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
		(error: unknown) => ({ items: undefined, error }),
	);
	return { ...outcome, hash };
}

describe('Signer text when the ledger lookup finds the transaction failed', () => {
	for (const path of ['signAndSubmit', 'signWithSubmit', 'submit'] as Path[]) {
		for (const continueOnFail of [false, true]) {
			const mode = continueOnFail ? 'Continue On Fail' : 'Stop';
			it(`${path}, ${mode}: says failed on the ledger and nothing paid, submitted false`, async () => {
				const { items, error, hash } = await runSigner(path, continueOnFail);
				let text: string;
				if (continueOnFail) {
					const json = items![0]![0]!.json as Record<string, unknown>;
					const details = json.details as Record<string, unknown>;
					text = String(json.error);
					expect(details.failedOnLedger).toBe(true);
					expect(details.outcomeUnknown).toBeUndefined();
					expect(details.submitted).toBe(false);
				} else {
					text = errorText(error);
				}
				expect(text).toContain(hash);
				expect(text).toMatch(/on the ledger as failed/i);
				expect(text).toMatch(/payment did not happen/i);
				expect(text).not.toMatch(/may have been paid/i);
			});
		}
	}
});
