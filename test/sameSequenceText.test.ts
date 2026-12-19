/**
 * A submit that timed out or lost its connection, with every lookup answering
 * 404, may be the losing run of two that used the same sequence number. The
 * text names that case, keeps "may have been paid", and says "do not rebuild"
 * only with its condition (until a lookup shows the hash is not on the ledger).
 */
import { describe, expect, it } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';
import {
	errorText,
	signedPayment,
	submitScenario,
	withFastSleep,
	type Answer,
} from './helpers/submitScenario';
import { signerContext, unsignedPayment, walletCredential } from './helpers/signerContext';

type Path = 'signAndSubmit' | 'signWithSubmit' | 'submit';

function networkFailure(): Answer {
	const err = new Error('socket hang up') as Error & { code?: string };
	err.code = 'ECONNRESET';
	throw err;
}

async function runSigner(path: Path, continueOnFail: boolean, submit: Answer | (() => Answer)) {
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
	const http = submitScenario({ submit, accounts: [destination] });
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
	const text = outcome.items
		? String((outcome.items[0]![0]!.json as Record<string, unknown>).error)
		: errorText(outcome.error);
	return { text, hash, http };
}

const CAUSES: Array<{ name: string; submit: Answer | (() => Answer) }> = [
	{ name: 'a 504 timeout', submit: { statusCode: 504, body: { title: 'Timeout' } } },
	{ name: 'a dropped connection', submit: networkFailure },
];

describe('uncertain submit with no record found names the same-sequence case', () => {
	for (const path of ['signAndSubmit', 'signWithSubmit', 'submit'] as Path[]) {
		for (const cause of CAUSES) {
			for (const continueOnFail of [false, true]) {
				const mode = continueOnFail ? 'Continue On Fail' : 'Stop';
				it(`${path}, ${cause.name}, ${mode}`, async () => {
					const { text, hash, http } = await runSigner(path, continueOnFail, cause.submit);
					expect(http.lookupsAfterPost(hash).length).toBe(5);
					expect(text).toContain(hash);
					expect(text).toMatch(/may have been paid/i);
					expect(text).toMatch(/same sequence number/i);
					expect(text).toMatch(/two runs/i);
					// "do not rebuild" only with its condition.
					expect(text).not.toMatch(/do not rebuild;/i);
					expect(text).toMatch(/do not rebuild until/i);
				});
			}
		}
	}
});
