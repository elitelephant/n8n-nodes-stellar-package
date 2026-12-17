/**
 * Sign seams: decode → dry policy (no spend commit) → (SEP-29 in the node) →
 * commit spend + load Keypair + sign. Never returns secretKey / seed.
 *
 * Key material is loaded only in commitAndSign (after SEP-29 in the node path).
 */

import { Keypair, StrKey, TransactionBuilder } from '../../bundled/stellarBase';
import {
	checkPolicy,
	paymentDestinationsOf,
	policyTransactionFromDecoded,
	type PolicyOperation,
	type PolicyTransaction,
	type PolicyViolation,
} from './checkPolicy';
import type { ParsedPolicy } from './policyParse';

/**
 * Derive wallet G from the secret seed without Keypair.fromSecret.
 * Used for dry source-guard before SEP-29; signing still loads Keypair only in commitAndSign.
 */
export function publicKeyFromSecretSeed(secretKey: string): string {
	const raw = StrKey.decodeEd25519SecretSeed(secretKey.trim());
	return Keypair.fromRawEd25519Seed(Buffer.from(raw)).publicKey();
}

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

/** Decoded envelope ready for SEP-29 then commitAndSign. */
export type DryCheckOk = {
	ok: true;
	/** Opaque decoded Transaction from fromXDR (kept for commitAndSign). */
	decoded: ReturnType<typeof TransactionBuilder.fromXDR>;
	policyTx: PolicyTransaction;
	paymentDestinations: string[];
	hasMemo: boolean;
	source: string;
	fee: string;
	operationCount: number;
};

export type DryCheckResult = DryCheckOk | SignWithinPolicyFail;

const INVALID_XDR =
	'Transaction XDR could not be decoded for this network passphrase. Enter a base64 transaction envelope built for the wallet network.';
const INVALID_SECRET =
	"'Secret Key' is not a valid Stellar secret seed. Enter a Stellar secret seed (56 characters starting with S) in the credential.";
const SIGN_FAILED =
	'Signing failed after policy check. Rebuild the transaction XDR and try again.';
const ALREADY_SIGNED =
	'This envelope already has a signature from this wallet. Use Submit for an already-signed XDR, or rebuild an unsigned envelope for Sign.';

/** Stellar signature hint = last 4 bytes of the ed25519 public key. */
function signatureHintFromG(walletPublicKey: string): Buffer {
	const raw = Buffer.from(StrKey.decodeEd25519PublicKey(walletPublicKey));
	return raw.subarray(raw.length - 4);
}

/** Normalize SDK / XDR hint shapes (Buffer, Uint8Array, or `{ value: Uint8Array }`). */
function asHintBytes(hintRaw: unknown): Buffer | undefined {
	if (hintRaw == null) return undefined;
	if (typeof hintRaw === 'function') {
		try {
			return asHintBytes((hintRaw as () => unknown)());
		} catch {
			return undefined;
		}
	}
	if (Buffer.isBuffer(hintRaw) || hintRaw instanceof Uint8Array) {
		return Buffer.from(hintRaw);
	}
	if (typeof hintRaw === 'object' && hintRaw !== null && 'value' in hintRaw) {
		return asHintBytes((hintRaw as { value: unknown }).value);
	}
	return undefined;
}

/** True when the decoded envelope already carries this wallet's signature hint. */
export function envelopeAlreadySignedByWallet(
	decoded: { signatures?: unknown },
	walletPublicKey: string,
): boolean {
	const sigs = decoded.signatures;
	if (!Array.isArray(sigs) || sigs.length === 0) return false;
	let hint: Buffer;
	try {
		hint = signatureHintFromG(walletPublicKey);
	} catch {
		return false;
	}
	for (const raw of sigs) {
		const sig = raw as { hint?: unknown };
		try {
			const h = asHintBytes(sig?.hint);
			if (h != null && h.equals(hint)) return true;
		} catch {
			// ignore malformed signature rows
		}
	}
	return false;
}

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

function readEnvelopeSource(parsed: unknown): string | undefined {
	const record = parsed as {
		source?: string;
		innerTransaction?: { source?: string };
	};
	if (typeof record.source === 'string') return record.source;
	if (typeof record.innerTransaction?.source === 'string') {
		return record.innerTransaction.source;
	}
	return undefined;
}

function toPolicyTx(parsed: ReturnType<typeof TransactionBuilder.fromXDR>): PolicyTransaction {
	const envelope = parsed as {
		fee?: string | number | bigint;
		source?: string;
		sequence?: string | number | bigint;
		operations?: PolicyOperation[];
		memo?: { type?: string; value?: unknown } | string | null;
		minAccountSequence?: unknown;
		minAccountSequenceAge?: unknown;
		minAccountSequenceLedgerGap?: unknown;
		extraSigners?: unknown;
		ledgerBounds?: unknown;
		innerTransaction?: {
			fee?: string | number | bigint;
			source?: string;
			sequence?: string | number | bigint;
			operations?: PolicyOperation[];
			memo?: { type?: string; value?: unknown } | string | null;
			timeBounds?: { minTime?: string | number; maxTime?: string | number };
			minAccountSequence?: unknown;
			minAccountSequenceAge?: unknown;
			minAccountSequenceLedgerGap?: unknown;
			extraSigners?: unknown;
			ledgerBounds?: unknown;
		};
	};
	return policyTransactionFromDecoded({
		fee: envelope.fee,
		source: readEnvelopeSource(parsed),
		sequence: envelope.sequence ?? envelope.innerTransaction?.sequence,
		operations: envelope.operations,
		memo: envelope.memo,
		minAccountSequence: envelope.minAccountSequence,
		minAccountSequenceAge: envelope.minAccountSequenceAge,
		minAccountSequenceLedgerGap: envelope.minAccountSequenceLedgerGap,
		extraSigners: envelope.extraSigners,
		ledgerBounds: envelope.ledgerBounds,
		innerTransaction: envelope.innerTransaction,
		timeBounds: readTimeBounds(parsed),
	});
}

/**
 * Hash of an unsigned envelope (signatures do not change it), or undefined when
 * the text is not an envelope for this network passphrase. Keys the per-envelope
 * debit record, so a second Sign of the same envelope is not debited twice.
 */
export function unsignedEnvelopeHash(unsignedXdr: unknown, networkPassphrase: string): string | undefined {
	const xdrText = typeof unsignedXdr === 'string' ? unsignedXdr.trim() : '';
	if (xdrText === '') return undefined;
	try {
		const decoded = TransactionBuilder.fromXDR(xdrText, networkPassphrase);
		return Buffer.from(decoded.hash()).toString('hex');
	} catch {
		return undefined;
	}
}

/**
 * The account whose sequence number an envelope uses (the inner transaction's
 * source for a fee-bump), or undefined when the text is not an envelope for this
 * network passphrase.
 */
export function envelopeSequenceSource(xdr: unknown, networkPassphrase: string): string | undefined {
	const xdrText = typeof xdr === 'string' ? xdr.trim() : '';
	if (xdrText === '') return undefined;
	try {
		const decoded = TransactionBuilder.fromXDR(xdrText, networkPassphrase) as {
			source?: string;
			innerTransaction?: { source?: string };
		};
		const source = decoded.innerTransaction?.source ?? decoded.source;
		return typeof source === 'string' && source !== '' ? source : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Decode XDR and run policy with commitSpend:false (no spentByAsset mutation).
 * Does not load Keypair and does not sign.
 */
export function dryCheckWithinPolicy(args: {
	unsignedXdr: string;
	networkPassphrase: string;
	policy: ParsedPolicy;
	/** Shared spend across Sign items; read for caps, never written here. */
	spentByAsset?: Map<string, bigint>;
	nowSeconds?: number;
	/** When set, envelope source and op sources must match this wallet G. */
	walletPublicKey?: string;
}): DryCheckResult {
	const xdrText = typeof args.unsignedXdr === 'string' ? args.unsignedXdr.trim() : '';
	if (xdrText === '') {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	let decoded: ReturnType<typeof TransactionBuilder.fromXDR>;
	try {
		decoded = TransactionBuilder.fromXDR(xdrText, args.networkPassphrase);
	} catch {
		return { ok: false, kind: 'invalid_xdr', message: INVALID_XDR };
	}

	if (
		args.walletPublicKey &&
		envelopeAlreadySignedByWallet(decoded, args.walletPublicKey)
	) {
		return { ok: false, kind: 'invalid_xdr', message: ALREADY_SIGNED };
	}

	const policyTx = toPolicyTx(decoded);
	const violation = checkPolicy(args.policy, policyTx, {
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
		commitSpend: false,
		walletPublicKey: args.walletPublicKey,
	});
	if (violation !== undefined) {
		return { ok: false, kind: 'policy', violation };
	}

	const source =
		typeof policyTx.source === 'string' && policyTx.source
			? policyTx.source
			: readEnvelopeSource(decoded) ?? '';

	return {
		ok: true,
		decoded,
		policyTx,
		paymentDestinations: paymentDestinationsOf(policyTx),
		hasMemo: policyTx.hasMemo === true,
		source,
		fee: policyTx.fee,
		operationCount: policyTx.operations.length,
	};
}

/**
 * After SEP-29 PASS: load Keypair, re-check with wallet source guard, sign,
 * then commit spend. Mutates spentByAsset only after a successful sign.
 */
export function commitAndSign(args: {
	decoded: ReturnType<typeof TransactionBuilder.fromXDR>;
	policyTx: PolicyTransaction;
	secretKey: string;
	policy: ParsedPolicy;
	spentByAsset?: Map<string, bigint>;
	nowSeconds?: number;
}): SignWithinPolicyResult {
	let keypair: { publicKey: () => string; sign?: unknown };
	try {
		keypair = Keypair.fromSecret(args.secretKey.trim());
	} catch {
		return { ok: false, kind: 'invalid_secret', message: INVALID_SECRET };
	}

	const walletPublicKey = keypair.publicKey();
	const preSign = checkPolicy(args.policy, args.policyTx, {
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
		commitSpend: false,
		walletPublicKey,
	});
	if (preSign !== undefined) {
		return { ok: false, kind: 'policy', violation: preSign };
	}

	try {
		args.decoded.sign(keypair as never);
	} catch {
		return {
			ok: false,
			kind: 'invalid_xdr',
			message: SIGN_FAILED,
		};
	}

	// Cupo commits only after a valid signature exists.
	const committed = checkPolicy(args.policy, args.policyTx, {
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
		commitSpend: true,
		walletPublicKey,
	});
	if (committed !== undefined) {
		// Unreachable when preSign passed with the same map; keep fail-closed.
		return { ok: false, kind: 'policy', violation: committed };
	}

	const signedXdr = envelopeToXdr(args.decoded);
	const hash = Buffer.from(args.decoded.hash()).toString('hex');

	return {
		ok: true,
		signedXdr,
		hash,
		publicKey: walletPublicKey,
		source: args.policyTx.source ?? walletPublicKey,
		fee: args.policyTx.fee,
		operationCount: args.policyTx.operations.length,
		paymentDestinations: paymentDestinationsOf(args.policyTx),
		hasMemo: args.policyTx.hasMemo === true,
	};
}

/**
 * Convenience for unit tests: dryCheck then commitAndSign (no SEP-29).
 * Production Sign path in the node inserts assertMemoRequirements between seams.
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
	let walletPublicKey: string | undefined;
	try {
		walletPublicKey = publicKeyFromSecretSeed(args.secretKey);
	} catch {
		return { ok: false, kind: 'invalid_secret', message: INVALID_SECRET };
	}
	const dry = dryCheckWithinPolicy({
		unsignedXdr: args.unsignedXdr,
		networkPassphrase: args.networkPassphrase,
		policy: args.policy,
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
		walletPublicKey,
	});
	if (!dry.ok) {
		return dry;
	}
	return commitAndSign({
		decoded: dry.decoded,
		policyTx: dry.policyTx,
		secretKey: args.secretKey,
		policy: args.policy,
		spentByAsset: args.spentByAsset,
		nowSeconds: args.nowSeconds,
	});
}
