/**
 * Within-policy checks (amounts, destinations, fee, ops, time bounds, cumulative).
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
const FUTURE = Math.floor(Date.now() / 1000) + 3600;

function buildPaymentXdr(opts: {
	source: ReturnType<typeof sdk.Keypair.random>;
	destination: string;
	amount: string;
	fee?: string;
	maxTime?: number;
	extraOps?: object[];
}): string {
	const account = new sdk.Account(opts.source.publicKey(), '1');
	const builder = new sdk.TransactionBuilder(account, {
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
		builder.addOperation(op as never);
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
		const violation = checkPolicy(policyFor(dest), tx);
		expect(violation?.message).toMatch(/no upper time bound/);
	});

	it('rejects non-payment operations even if listed would have been allowed historically', () => {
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
		const policy = parsePolicyFields({
			maxAmounts: 'XLM=10',
			allowedDestinations: `${dest}\n${mergeDest}`,
			allowedOperations: 'payment',
			allowedAssets: 'XLM',
			maxFee: 1000,
			allowMessageSigning: false,
		});
		if (!policy.ok) throw new Error('policy');
		const violation = checkPolicy(policy.policy, tx);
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
		const violation = checkPolicy(policyFor(dest, '10'), tx);
		expect(violation?.message).toMatch(/exceeds 'Maximum Amounts'|more than 'Maximum Amounts'/);
	});

	it('G allow-list entry covers muxed M of that account', () => {
		const base = sdk.Keypair.random().publicKey();
		const mux = new sdk.MuxedAccount(new sdk.Account(base, '0'), '7').accountId();
		expect(isAllowedDestination([base], mux)).toBe(true);
		expect(isAllowedDestination([mux], base)).toBe(false);
	});
});
