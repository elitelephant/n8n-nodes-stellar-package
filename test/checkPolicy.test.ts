/**
 * Within-policy checks (amounts, destinations, fee, ops, time bounds, cumulative).
 */
import { describe, expect, it } from 'vitest';
import {
	checkPolicy,
	policyTransactionFromDecoded,
	isAllowedDestination,
	memoHasPayload,
	MAX_SIGN_TIME_WINDOW_SECONDS,
} from '../nodes/StellarSigner/checkPolicy';
import { parsePolicyFields } from '../nodes/StellarSigner/policyParse';
import * as sdk from '@stellar/stellar-sdk/base';

const PASSPHRASE = sdk.Networks.TESTNET;
const NOW = Math.floor(Date.now() / 1000);
const FUTURE = NOW + 300;

function buildPaymentXdr(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	fee?: string;
	maxTime?: number;
	extraOps?: object[];
	memo?: ReturnType<typeof sdk.Memo.text>;
}): string {
	const account = new sdk.Account(opts.source.publicKey(), '1');
	let builder = new sdk.TransactionBuilder(account, {
		fee: opts.fee ?? '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: opts.maxTime ?? FUTURE },
	}).addOperation(
		sdk.Operation.payment({
			destination: opts.destination,
			asset: sdk.Asset.native(),
			amount: opts.amount,
		}),
	);
	for (const op of opts.extraOps ?? []) {
		builder = builder.addOperation(op as never) as typeof builder;
	}
	if (opts.memo) {
		builder = builder.addMemo(opts.memo) as typeof builder;
	}
	return builder.build().toXDR();
}

function policyFor(dest: string, maxXlm = '10', maxFee = 1000) {
	const parsed = parsePolicyFields({
		maxAmounts: `XLM=${maxXlm}`,
		allowedDestinations: dest,
		allowedOperations: 'payment',
		allowedAssets: 'XLM',
		maxFee,
		allowMessageSigning: false,
	});
	if (!parsed.ok) throw new Error('fixture policy must parse');
	return parsed.policy;
}

describe('checkPolicy (within-policy)', () => {
	it('accepts a native payment within amount, destination, and fee', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		expect(checkPolicy(policyFor(dest), tx, { nowSeconds: NOW })).toBeUndefined();
	});

	it('rejects over-amount XLM', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '50' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10'), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/more than 'Maximum Amounts'/);
	});

	it('names the operation when a single payment is just over the per-run limit', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '10.0000001' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10'), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/more than 'Maximum Amounts'/);
	});

	it('rejects a destination not on the allow-list', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const other = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(other), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/Allowed Destinations/);
		expect(violation?.description ?? '').not.toContain(dest);
	});

	it('rejects fee over Maximum Fee', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1', fee: '5000' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10', 1000), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/fee is over/);
	});

	it('rejects maxTime 0 (no upper time bound)', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({
			source,
			destination: dest,
			amount: '1',
			maxTime: 0,
		});
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/no upper time bound/);
	});

	it('rejects maxTime beyond the Sign window', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({
			source,
			destination: dest,
			amount: '1',
			maxTime: NOW + MAX_SIGN_TIME_WINDOW_SECONDS + 60,
		});
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/too far in the future/);
	});

	it('rejects a maxTime that is now or already past', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		for (const maxTime of [NOW, NOW - 1]) {
			const xdr = buildPaymentXdr({ source, destination: dest, amount: '1', maxTime });
			const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
			const tx = policyTransactionFromDecoded(decoded as never);
			const violation = checkPolicy(policyFor(dest), tx, { nowSeconds: NOW });
			expect(violation?.message).toMatch(/has already expired/);
		}
		const fresh = buildPaymentXdr({ source, destination: dest, amount: '1', maxTime: NOW + 1 });
		const freshTx = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(fresh, PASSPHRASE) as never,
		);
		expect(checkPolicy(policyFor(dest), freshTx, { nowSeconds: NOW })).toBeUndefined();
	});

	it('rejects missing Maximum Amounts even if parse omitted them', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(
			{
				maxFee: 1000n,
				allowedDestinations: [dest],
				allowMessageSigning: false,
			},
			tx,
			{ nowSeconds: NOW },
		);
		expect(violation?.message).toMatch(/Maximum Amounts/);
	});

	it('rejects muxed destinations', () => {
		const source = sdk.Keypair.random();
		const base = sdk.Keypair.random().publicKey();
		const mux = new sdk.MuxedAccount(new sdk.Account(base, '0'), '7').accountId();
		const xdr = buildPaymentXdr({ source, destination: mux, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(base), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/muxed/);
	});

	it('rejects non-payment operations', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const mergeDest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({
			source,
			destination: dest,
			amount: '1',
			extraOps: [sdk.Operation.accountMerge({ destination: mergeDest })],
		});
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/accountMerge/);
	});

	it('rejects cumulative payments that exceed the per-asset cap', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({
			source,
			destination: dest,
			amount: '6',
			extraOps: [
				sdk.Operation.payment({
					destination: dest,
					asset: sdk.Asset.native(),
					amount: '6',
				}),
			],
		});
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10'), tx, { nowSeconds: NOW });
		expect(violation?.message).toMatch(/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/);
	});

	it('accumulates caps across Sign items via spentByAsset', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const spent = new Map<string, bigint>();
		const first = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(
				buildPaymentXdr({ source, destination: dest, amount: '6' }),
				PASSPHRASE,
			) as never,
		);
		expect(checkPolicy(policyFor(dest, '10'), first, { spentByAsset: spent, nowSeconds: NOW })).toBeUndefined();
		const second = policyTransactionFromDecoded(
			sdk.TransactionBuilder.fromXDR(
				buildPaymentXdr({ source, destination: dest, amount: '6' }),
				PASSPHRASE,
			) as never,
		);
		const violation = checkPolicy(policyFor(dest, '10'), second, {
			spentByAsset: spent,
			nowSeconds: NOW,
		});
		expect(violation?.message).toMatch(/exceeds 'Maximum Amounts'/);
	});

	it('memoHasPayload rejects empty text and id 0', () => {
		expect(memoHasPayload({ type: 'text', value: '' })).toBe(false);
		expect(memoHasPayload({ type: 'text', value: '   ' })).toBe(false);
		expect(memoHasPayload({ type: 'id', value: '0' })).toBe(false);
		expect(memoHasPayload({ type: 'text', value: 'ok' })).toBe(true);
		expect(memoHasPayload(sdk.Memo.text(''))).toBe(false);
	});

	it('G allow-list helper still documents G→M coverage (ops refuse M separately)', () => {
		const base = sdk.Keypair.random().publicKey();
		const mux = new sdk.MuxedAccount(new sdk.Account(base, '0'), '7').accountId();
		expect(isAllowedDestination([base], mux)).toBe(true);
		expect(isAllowedDestination([mux], base)).toBe(false);
	});
});
