/**
 * Build refuses a Time Limit the Signer would not sign.
 *
 * The Signer refuses an envelope whose maxTime is more than 3600 seconds
 * ahead. A Build Time Limit above 3600 used to give a different Sign answer
 * depending on whether a clock second passed between Build and Sign. Build now
 * refuses it, with the field and the limit named, before it reads any account.
 * Fake Horizon only.
 */
import { describe, expect, it, vi } from 'vitest';
import * as sdk from '@stellar/stellar-sdk/base';

import { StellarV1 } from '../nodes/Stellar/v1/StellarV1.node';
import { MAX_SIGN_TIME_WINDOW_SECONDS } from '../nodes/StellarSigner/checkPolicy';
import { buildPayment } from '../transport/buildPayment';
import { assertTimeLimitCoversBatch, SIGNER_MAX_WINDOW_SECONDS } from '../transport/batchTiming';
import { HorizonTransport } from '../transport/horizonTransport';
import { HorizonTransportError } from '../transport/types';

const PASSPHRASE = sdk.Networks.TESTNET;
const HORIZON = 'https://horizon-testnet.stellar.org';
const SOURCE = sdk.Keypair.random().publicKey();
const DEST = sdk.Keypair.random().publicKey();

function horizon() {
	return vi.fn(async (req: Record<string, unknown>) => {
		const path = String(req.url ?? '').replace(/^https?:\/\/[^/]+\/?/, '');
		if (path === '' || path === '/') return { network_passphrase: PASSPHRASE };
		if (path === `accounts/${SOURCE}` || path === `accounts/${DEST}`) {
			const id = path.slice('accounts/'.length);
			return {
				id,
				account_id: id,
				sequence: '10',
				balances: [{ asset_type: 'native', balance: '100' }],
				data: {},
				data_attr: {},
			};
		}
		if (path === 'fee_stats') return { last_ledger_base_fee: 100 };
		throw new Error(`unexpected ${path}`);
	});
}

function params(timeLimitSeconds: number) {
	return {
		sourceAccount: SOURCE,
		destination: DEST,
		amount: '1',
		assetCode: 'XLM',
		networkPassphrase: PASSPHRASE,
		timeLimitSeconds,
		fee: '100',
	};
}

describe('Build refuses a Time Limit above the Signer window', () => {
	it.each([3601, 3631, 7200, 1_000_000_000])('Time Limit %s: refused, no request made', async (limit) => {
		const http = horizon();
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: HORIZON });
		const caught = await buildPayment(transport, params(limit)).catch((e: unknown) => e);
		expect(caught).toBeInstanceOf(HorizonTransportError);
		const error = caught as HorizonTransportError;
		expect(error.kind).toBe('invalid_time_bounds');
		expect(error.message).toMatch(/Time Limit \(Seconds\)/);
		expect(error.message).toMatch(/3600/);
		expect(http).not.toHaveBeenCalled();
	});

	it('Time Limit 3600 builds', async () => {
		const http = horizon();
		const transport = new HorizonTransport({ httpRequest: http as never, horizonUrl: HORIZON });
		const built = await buildPayment(transport, params(3600));
		expect(typeof built.transactionXdr).toBe('string');
	});

	it('the same Time Limit gives the same answer every time', async () => {
		const answers = new Set<string>();
		for (let run = 0; run < 5; run++) {
			const transport = new HorizonTransport({ httpRequest: horizon() as never, horizonUrl: HORIZON });
			const caught = await buildPayment(transport, params(3601)).then(
				() => 'built',
				(e: unknown) => (e instanceof HorizonTransportError ? e.kind : 'other'),
			);
			answers.add(caught);
		}
		expect([...answers]).toEqual(['invalid_time_bounds']);
	});
});

describe('Build and Sign use one time window', () => {
	it('the Build limit and the Signer window are the same number', () => {
		expect(SIGNER_MAX_WINDOW_SECONDS).toBe(MAX_SIGN_TIME_WINDOW_SECONDS);
	});

	it('Build refuses exactly one second past the Signer window and builds at it', async () => {
		const over = await buildPayment(
			new HorizonTransport({ httpRequest: horizon() as never, horizonUrl: HORIZON }),
			params(MAX_SIGN_TIME_WINDOW_SECONDS + 1),
		).catch((e: unknown) => e);
		expect(over).toBeInstanceOf(HorizonTransportError);
		const at = await buildPayment(
			new HorizonTransport({ httpRequest: horizon() as never, horizonUrl: HORIZON }),
			params(MAX_SIGN_TIME_WINDOW_SECONDS),
		);
		expect(typeof at.transactionXdr).toBe('string');
	});
});

describe('A batch too large for the window says to split it', () => {
	it('451 items need more than 3600 s: the message says split, not raise the limit', () => {
		let message = '';
		try {
			assertTimeLimitCoversBatch(3600, 451);
		} catch (e) {
			message = (e as Error).message;
		}
		expect(message).toMatch(/3600/);
		expect(message).toMatch(/450 items/);
		expect(message).toMatch(/[Ss]plit/);
		expect(message).not.toMatch(/Raise Time Limit/);
	});

	it('450 items fit at 3600 s', () => {
		expect(() => assertTimeLimitCoversBatch(3600, 450)).not.toThrow();
	});
});

describe('Stellar node Build: Time Limit above 3600', () => {
	function ctx(timeLimit: unknown, http: ReturnType<typeof horizon>, asTool = false) {
		return {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name: string, _i: number, fallback?: unknown) => {
				const values: Record<string, unknown> = {
					resource: 'payment',
					operation: 'buildPayment',
					sourceAccount: SOURCE,
					destination: DEST,
					amount: '1',
					assetCode: 'XLM',
					assetIssuer: '',
					memo: '',
					timeLimit,
					fee: '100',
				};
				if (name in values) return values[name];
				if (fallback !== undefined) return fallback;
				return '';
			},
			getCredentials: async () => ({ horizonUrl: HORIZON, networkPassphrase: PASSPHRASE }),
			getNode: () => ({ name: 'Stellar', typeVersion: 2 }),
			continueOnFail: () => true,
			isToolExecution: () => asTool,
			helpers: { httpRequest: http },
		};
	}

	it.each([
		{ label: 'number 3601', value: 3601, asTool: false },
		{ label: 'text "3601"', value: '3601', asTool: false },
		{ label: 'number 3631 as a tool', value: 3631, asTool: true },
	])('$label: error item naming the field and 3600; no account read', async ({ value, asTool }) => {
		const http = horizon();
		const out = await new StellarV1().execute.call(ctx(value, http, asTool) as never);
		const json = out[0]![0]!.json as Record<string, unknown>;
		expect(String(json.error)).toMatch(/Time Limit \(Seconds\)/);
		expect(String(json.error)).toMatch(/3600/);
		expect(json).not.toHaveProperty('transactionXdr');
		// Only the network check Build makes before any item.
		const paths = http.mock.calls.map((c) => String((c[0] as { url?: string }).url));
		expect(paths.filter((p) => /accounts|fee_stats/.test(p))).toEqual([]);
	});

	it('the Time Limit field says at most 3600', () => {
		const field = new StellarV1().description.properties.find((p) => p.name === 'timeLimit');
		expect(String(field?.description ?? '')).toMatch(/at most 3600/i);
	});
});
