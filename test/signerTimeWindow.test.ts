/**
 * Signer: Sign and Submit refuses an envelope whose time window is about to
 * close, before anything is signed or posted. Fake Horizon, fixed clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { fakeHorizonHttp } from './helpers/fakeHorizon';
import {
	TESTNET_PASSPHRASE,
	postCount,
	signerContext,
	unsignedPayment,
	walletCredential,
} from './helpers/signerContext';
import { StellarSignerV1 } from '../nodes/StellarSigner/v1/StellarSignerV1.node';

const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);
const NOW = Math.floor(NOW_MS / 1000);

function setup(secondsLeft: number, continueOnFail: boolean) {
	const source = sdk.Keypair.random();
	const destination = sdk.Keypair.random().publicKey();
	const built = unsignedPayment({ source, destination, maxTime: NOW + secondsLeft });
	const httpRequest = fakeHorizonHttp({
		passphrase: TESTNET_PASSPHRASE,
		accountId: destination,
		submit: { statusCode: 200, body: { hash: built.hash, successful: true, ledger: 7 } },
	});
	const ctx = signerContext({
		operation: 'signAndSubmit',
		wallet: walletCredential(source, destination),
		items: [{ xdr: built.xdr }],
		httpRequest,
		continueOnFail,
	});
	return { ctx, httpRequest };
}

describe('Sign and Submit time window before submit', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'], now: NOW_MS });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('refuses with 10 seconds left and posts nothing', async () => {
		const { ctx, httpRequest } = setup(10, true);
		const out = await new StellarSignerV1().execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		const details = json.details as Record<string, unknown>;
		expect(details.kind).toBe('time_window_too_small');
		expect(details.submitted).toBe(false);
		expect(String(json.error)).toMatch(/Remaining time window is 10s/);
		expect(postCount(httpRequest)).toBe(0);
	});

	it('stops the run with 10 seconds left when Continue On Fail is off', async () => {
		const { ctx, httpRequest } = setup(10, false);
		await expect(new StellarSignerV1().execute.call(ctx as never)).rejects.toThrow(
			/Remaining time window is 10s/,
		);
		expect(postCount(httpRequest)).toBe(0);
	});

	it('submits with 20 seconds left', async () => {
		const { ctx, httpRequest } = setup(20, false);
		const out = await new StellarSignerV1().execute.call(ctx as never);
		const json = out[0][0].json as Record<string, unknown>;
		expect(json.submitted).toBe(true);
		expect(postCount(httpRequest)).toBe(1);
	});
});
