/**
 * Decode unsigned XDR → checkPolicy → Keypair.sign via bundled `/base`.
 * Never returns secretKey / seed. Pure relative to n8n (Horizon submit stays in the node).
 */

import { Keypair, TransactionBuilder } from '../../bundled/stellarBase';
import {
	checkPolicy,
	policyTransactionFromDecoded,
	type PolicyOperation,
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

function envelopeToXdr(tx: { toXDR?: () => string; toXdr?: () => string }): string {
	if (typeof tx.toXDR === 'function') {
		return tx.toXDR();
	}
	if (typeof tx.toXdr === 'function') {
		return tx.toXdr();
	}
	throw new Error('Decoded transaction has no toXDR()');
}

/**
 * Sign an unsigned (or partially signed) envelope after within-policy checks.
 * Does not submit. Does not echo the secret in errors or the result.
 */
export function signWithinPolicy(args: {
	unsignedXdr: string;
	networkPassphrase: string;
	secretKey: string;
	policy: ParsedPolicy;
}): SignWithinPolicyResult {
	const xdrText = typeof args.unsignedXdr === 'string' ? args.unsignedXdr.trim() : '';
	if (xdrText === '') {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	let keypair: { publicKey: () => string; secret: () => string };
	try {
		keypair = Keypair.fromSecret(args.secretKey.trim());
	} catch {
		return { ok: false, kind: 'invalid_secret', message: INVALID_SECRET };
	}

	let parsed: ReturnType<typeof TransactionBuilder.fromXDR>;
	try {
		parsed = TransactionBuilder.fromXDR(xdrText, args.networkPassphrase);
	} catch {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	const policyTx = policyTransactionFromDecoded(
		parsed as {
			fee?: string;
			operations?: PolicyOperation[];
			innerTransaction?: { fee?: string; operations?: PolicyOperation[] };
		},
	);
	const violation = checkPolicy(args.policy, policyTx);
	if (violation !== undefined) {
		return { ok: false, kind: 'policy', violation };
	}

	try {
		parsed.sign(keypair);
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return {
			ok: false,
			kind: 'invalid_xdr',
			message: `Signing failed after policy check. ${detail}`,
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
	};
}
