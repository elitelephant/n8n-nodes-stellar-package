/**
 * Decode unsigned XDR → checkPolicy → Keypair.sign via bundled `/base`.
 * Never returns secretKey / seed. Key material is loaded only after policy PASS.
 */

import { Keypair, TransactionBuilder } from '../../bundled/stellarBase';
import {
	checkPolicy,
	paymentDestinationsOf,
	policyTransactionFromDecoded,
	type PolicyOperation,
	type PolicyTransaction,
	type PolicyViolation,
} from './checkPolicy';
import type { ParsedPolicy } from './policyParse';

export type SignWithinPolicyOk = {
	ok: true;
	signedXdr: string;
	hash: string;
	publicKey: string;
	source: string;
	fee: string;
	operationCount: number;
	/** Destinations for optional SEP-29 Horizon checks before/with submit. */
	paymentDestinations: string[];
	hasMemo: boolean;
};

export type SignWithinPolicyFail =
	| { ok: false; kind: 'invalid_xdr'; message: string }
	| { ok: false; kind: 'invalid_secret'; message: string }
	| { ok: false; kind: 'policy'; violation: PolicyViolation };

export type SignWithinPolicyResult = SignWithinPolicyOk | SignWithinPolicyFail;

const INVALID_XDR =
	'Transaction XDR could not be decoded for this network passphrase. Enter a base64 transaction envelope built for the wallet network.';
const INVALID_SECRET =
	"'Secret Key' is not a valid Stellar secret seed. Enter a Stellar secret seed (56 characters starting with S) in the credential.";
const SIGN_FAILED =
	'Signing failed after policy check. Rebuild the transaction XDR and try again.';

function envelopeToXdr(tx: { toXDR?: () => string; toXdr?: () => string }): string {
	if (typeof tx.toXDR === 'function') {
		return tx.toXDR();
	}
	if (typeof tx.toXdr === 'function') {
		return tx.toXdr();
	}
	throw new Error('Decoded transaction has no toXDR()');
}

function readTimeBounds(parsed: unknown): PolicyTransaction['timeBounds'] {
	const record = parsed as {
		timeBounds?: { minTime?: string | number; maxTime?: string | number };
		innerTransaction?: {
			timeBounds?: { minTime?: string | number; maxTime?: string | number };
		};
	};
	return record.innerTransaction?.timeBounds ?? record.timeBounds;
}

/**
 * Sign an unsigned (or partially signed) envelope after within-policy checks.
 * Does not submit. Does not echo the secret in errors or the result.
 * Loads Keypair only after checkPolicy passes.
 */
export function signWithinPolicy(args: {
	unsignedXdr: string;
	networkPassphrase: string;
	secretKey: string;
	policy: ParsedPolicy;
	/** Shared spend across Sign items; mutated on PASS. */
	spentByAsset?: Map<string, bigint>;
	nowSeconds?: number;
}): SignWithinPolicyResult {
	const xdrText = typeof args.unsignedXdr === 'string' ? args.unsignedXdr.trim() : '';
	if (xdrText === '') {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	let parsed: ReturnType<typeof TransactionBuilder.fromXDR>;
	try {
		parsed = TransactionBuilder.fromXDR(xdrText, args.networkPassphrase);
	} catch {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	// Do not object-spread the SDK Transaction: fee/operations are often getters
	// and would be dropped. Read fields explicitly.
	const envelope = parsed as {
		fee?: string | number | bigint;
		operations?: PolicyOperation[];
		memo?: { type?: string; value?: unknown } | string | null;
		innerTransaction?: {
			fee?: string | number | bigint;
			operations?: PolicyOperation[];
			memo?: { type?: string; value?: unknown } | string | null;
			timeBounds?: { minTime?: string | number; maxTime?: string | number };
		};
	};
	const policyTx = policyTransactionFromDecoded({
		fee: envelope.fee,
		operations: envelope.operations,
		memo: envelope.memo,
		innerTransaction: envelope.innerTransaction,
		timeBounds: readTimeBounds(parsed),
	});

	const violation = checkPolicy(args.policy, policyTx, {
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
	});
	if (violation !== undefined) {
		return { ok: false, kind: 'policy', violation };
	}

	let keypair: { publicKey: () => string };
	try {
		keypair = Keypair.fromSecret(args.secretKey.trim());
	} catch {
		return { ok: false, kind: 'invalid_secret', message: INVALID_SECRET };
	}

	try {
		parsed.sign(keypair as never);
	} catch {
		return {
			ok: false,
			kind: 'invalid_xdr',
			message: SIGN_FAILED,
		};
	}

	const signedXdr = envelopeToXdr(parsed);
	const hash = Buffer.from(parsed.hash()).toString('hex');
	const source =
		typeof (parsed as { source?: string }).source === 'string'
			? String((parsed as { source: string }).source)
			: keypair.publicKey();

	return {
		ok: true,
		signedXdr,
		hash,
		publicKey: keypair.publicKey(),
		source,
		fee: policyTx.fee,
		operationCount: policyTx.operations.length,
		paymentDestinations: paymentDestinationsOf(policyTx),
		hasMemo: policyTx.hasMemo === true,
	};
}
