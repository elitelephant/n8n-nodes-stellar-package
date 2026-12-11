/**
 * Lote 4: within-policy checks (amounts, destinations, fee, ops) on decoded XDR.
 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
	checkPolicy,
	policyTransactionFromDecoded,
	isAllowedDestination,
} = require(join(root, 'dist/nodes/StellarSigner/checkPolicy.js')) as typeof import('../nodes/StellarSigner/checkPolicy');

const { parsePolicyFields } = require(join(
	root,
	'dist/nodes/StellarSigner/policyParse.js',
)) as typeof import('../nodes/StellarSigner/policyParse');

const sdk = require('@stellar/stellar-sdk/base') as typeof import('@stellar/stellar-sdk/base');

const PASSPHRASE = sdk.Networks.TESTNET;

function buildPaymentXdr(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	fee?: string;
}): string {
	const account = new sdk.Account(opts.source.publicKey(), '1');
	return new sdk.TransactionBuilder(account, {
		fee: opts.fee ?? '100',
		networkPassphrase: PASSPHRASE,
		timebounds: { minTime: 0, maxTime: 0 },
	})
		.addOperation(
			sdk.Operation.payment({
				destination: opts.destination,
				asset: sdk.Asset.native(),
				amount: opts.amount,
			}),
		)
		.build()
		.toXDR();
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
		expect(checkPolicy(policyFor(dest), tx)).toBeUndefined();
	});

	it('rejects over-amount XLM', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '50' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10'), tx);
		expect(violation?.message).toMatch(/more than 'Maximum Amounts'/);
	});

	it('rejects a destination not on the allow-list', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const other = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(other), tx);
		expect(violation?.message).toMatch(/Allowed Destinations/);
		expect(violation?.description ?? '').not.toContain(dest);
	});

	it('rejects fee over Maximum Fee', () => {
		const source = sdk.Keypair.random();
		const dest = sdk.Keypair.random().publicKey();
		const xdr = buildPaymentXdr({ source, destination: dest, amount: '1', fee: '5000' });
		const decoded = sdk.TransactionBuilder.fromXDR(xdr, PASSPHRASE);
		const tx = policyTransactionFromDecoded(decoded as never);
		const violation = checkPolicy(policyFor(dest, '10', 1000), tx);
		expect(violation?.message).toMatch(/fee is over/);
	});

	it('G allow-list entry covers muxed M of that account', () => {
		const base = sdk.Keypair.random().publicKey();
		const mux = new sdk.MuxedAccount(new sdk.Account(base, '0'), '7').accountId();
		expect(isAllowedDestination([base], mux)).toBe(true);
		expect(isAllowedDestination([mux], base)).toBe(false);
	});
});
