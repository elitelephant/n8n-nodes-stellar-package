/**
 * Builds of the same payment in the same second get different transaction hashes.
 *
 * Two runs that build the same payment (same source, sequence, amount, memo) in
 * the same second used to produce the same envelope, so both Signers submitted
 * one transaction and both reported success for one payment. Build now moves
 * minTime back by a random number of seconds as well as salting maxTime, so
 * same-second Builds almost never share a hash. It can never be impossible:
 * a Stellar envelope has no free nonce field (memo, time bounds and fee only).
 *
 * The clock is frozen and Math.random is a seeded generator, so the counts
 * below are the same on every run. 10,000 Builds in all: 1,250 rounds of 4
 * same-second Builds at Time Limit 300 and 1,250 at Time Limit 3600.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { HorizonTransport } from '../transport/horizonTransport';
import { buildPayment } from '../transport/buildPayment';

const PASSPHRASE = sdk.Networks.TESTNET;
const SOURCE = sdk.Keypair.random().publicKey();
const DEST = sdk.Keypair.random().publicKey();
const NOW_MS = Date.UTC(2026, 11, 17, 12, 0, 0);

/** mulberry32: small seeded generator in [0, 1). */
function seeded(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function transport() {
	const httpRequest = async (opts: Record<string, unknown>) => {
		const path = String(opts.url ?? '').replace(/^https?:\/\/[^/]+\/?/, '');
		if (path === '' || path === '/') return { network_passphrase: PASSPHRASE };
		if (path === `accounts/${SOURCE}` || path === `accounts/${DEST}`) {
			const id = path.slice('accounts/'.length);
			return {
				id,
				account_id: id,
				sequence: '41',
				balances: [{ asset_type: 'native', balance: '100' }],
				data: {},
				data_attr: {},
			};
		}
		if (path === 'fee_stats') return { last_ledger_base_fee: 100 };
		throw new Error(`unexpected path ${path}`);
	};
	return new HorizonTransport({
		httpRequest: httpRequest as never,
		horizonUrl: 'https://horizon-testnet.stellar.org',
	});
}

async function hashOfBuild(t: HorizonTransport, timeLimitSeconds: number) {
	const result = await buildPayment(t, {
		sourceAccount: SOURCE,
		destination: DEST,
		amount: '1',
		assetCode: 'XLM',
		networkPassphrase: PASSPHRASE,
		timeLimitSeconds,
	});
	const tx = sdk.TransactionBuilder.fromXDR(result.transactionXdr, PASSPHRASE) as sdk.Transaction;
	return {
		hash: Buffer.from(tx.hash()).toString('hex'),
		minTime: Number(tx.timeBounds?.minTime ?? 0),
	};
}

async function roundsWithCollision(timeLimitSeconds: number, rounds: number): Promise<number> {
	const t = transport();
	let collided = 0;
	for (let r = 0; r < rounds; r++) {
		const hashes = new Set<string>();
		for (let k = 0; k < 4; k++) hashes.add((await hashOfBuild(t, timeLimitSeconds)).hash);
		if (hashes.size < 4) collided++;
	}
	return collided;
}

describe('same-second Builds of one payment', () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('1,250 rounds of 4 Builds at Time Limit 300 and at 3600 give no shared hash (seeded)', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: NOW_MS });
		vi.spyOn(Math, 'random').mockImplementation(seeded(20261217));
		const at300 = await roundsWithCollision(300, 1250);
		const at3600 = await roundsWithCollision(3600, 1250);
		expect({ at300, at3600 }).toEqual({ at300: 0, at3600: 0 });
	}, 120_000);

	it('minTime is always at least one second before now (no lower bound is required)', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: NOW_MS });
		const now = Math.floor(NOW_MS / 1000);
		const t = transport();
		for (const limit of [60, 300, 3600]) {
			for (let k = 0; k < 50; k++) {
				const { minTime } = await hashOfBuild(t, limit);
				expect(minTime).toBeLessThanOrEqual(now - 1);
				expect(minTime).toBeGreaterThan(0);
			}
		}
	});
});
