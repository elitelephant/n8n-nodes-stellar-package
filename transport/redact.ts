import { StrKey } from '../bundled/stellarBase';

/**
 * Secret scrub for every text a node returns or throws.
 *
 * n8n copies error messages, Continue On Fail items and node output into the
 * saved execution, the container log and an AI Agent's tool result. A value
 * typed into the wrong field (or a Horizon URL whose host is a secret seed)
 * must not travel there. Node code never quotes field values in messages;
 * this module is the second wall at the exits.
 *
 * Only text that decodes as a valid Stellar secret seed is hidden (version
 * byte and checksum checked, any letter case), so transaction envelopes,
 * hashes and public keys are never changed. Pure: no I/O, no timers.
 */

export const HIDDEN = '[value hidden]';

/** Keys whose values are envelopes or hashes: never rewritten. */
const XDR_KEYS = new Set([
	'envelope_xdr',
	'result_xdr',
	'result_meta_xdr',
	'fee_meta_xdr',
	'signedXdr',
	'hash',
]);

/** Keys that must never leave the Signer. */
const SECRET_KEYS = ['secretKey', 'seed'] as const;

/** 56 base32 characters starting with S, not inside a longer word (any letter case). */
const SEED_CANDIDATE = /(?<![A-Za-z0-9])[Ss][A-Za-z2-7]{55}(?![A-Za-z0-9])/g;

function isValidSeed(candidate: string): boolean {
	try {
		return StrKey.isValidEd25519SecretSeed(candidate.toUpperCase());
	} catch {
		return false;
	}
}

/** True when the text holds a valid secret seed in any letter case. */
export function looksLikeSecretSeed(text: string): boolean {
	for (const match of text.matchAll(SEED_CANDIDATE)) {
		if (isValidSeed(match[0])) return true;
	}
	return false;
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replace every valid secret seed (any letter case) with {@link HIDDEN}, and
 * every occurrence of a known secret in any letter case.
 */
export function scrubSecretShapes(text: string, knownSecrets: readonly string[] = []): string {
	let out = text.replace(SEED_CANDIDATE, (candidate) =>
		isValidSeed(candidate) ? HIDDEN : candidate,
	);
	for (const secret of knownSecrets) {
		const s = secret.trim();
		if (s.length < 8) continue;
		out = out.replace(new RegExp(escapeRegExp(s), 'gi'), HIDDEN);
	}
	return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object') return false;
	const proto = Object.getPrototypeOf(value) as unknown;
	return proto === Object.prototype || proto === null;
}

function scrubValue(
	value: unknown,
	known: readonly string[],
	seen: WeakSet<object>,
): unknown {
	if (typeof value === 'string') return scrubSecretShapes(value, known);
	if (Array.isArray(value)) {
		if (seen.has(value)) return value;
		seen.add(value);
		return value.map((v) => scrubValue(v, known, seen));
	}
	if (isPlainObject(value)) {
		if (seen.has(value)) return value;
		seen.add(value);
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value)) {
			out[key] = XDR_KEYS.has(key) ? v : scrubValue(v, known, seen);
		}
		return out;
	}
	return value;
}

/**
 * Copy of a JSON value with every string scrubbed, at any depth. Values under
 * envelope and hash keys are kept as they are.
 */
export function scrubJsonValue(value: unknown, knownSecrets: readonly string[] = []): unknown {
	return scrubValue(value, knownSecrets, new WeakSet());
}

/**
 * Signer output guard, for success items and Continue On Fail error items.
 * Removes secret keys and scrubs every other value in place. Never throws:
 * an item already marked submitted keeps its hash and envelope.
 */
export function hideSecretsInItem(json: Record<string, unknown>, secretKey: string): void {
	const known = secretKey ? [secretKey] : [];
	for (const key of SECRET_KEYS) delete json[key];
	for (const key of Object.keys(json)) {
		if (XDR_KEYS.has(key)) continue;
		json[key] = scrubJsonValue(json[key], known);
	}
}

const ERROR_TEXT_KEYS = ['message', 'stack', 'description'] as const;
const ERROR_DATA_KEYS = ['messages', 'errorResponse', 'context', 'body'] as const;

/**
 * Scrub a thrown error in place before it leaves a node: message, stack,
 * description, n8n's message list, error response, context and cause.
 * Returns the same error.
 */
export function scrubErrorInPlace<T>(error: T, knownSecrets: readonly string[] = []): T {
	scrubErrorObject(error, knownSecrets, new WeakSet());
	return error;
}

function scrubErrorObject(error: unknown, known: readonly string[], seen: WeakSet<object>): void {
	if (error === null || typeof error !== 'object' || seen.has(error)) return;
	seen.add(error);
	const target = error as Record<string, unknown>;
	for (const key of ERROR_TEXT_KEYS) {
		const v = target[key];
		if (typeof v === 'string') target[key] = scrubSecretShapes(v, known);
	}
	for (const key of ERROR_DATA_KEYS) {
		if (target[key] !== undefined) target[key] = scrubJsonValue(target[key], known);
	}
	const cause = target.cause;
	if (cause instanceof Error) scrubErrorObject(cause, known, seen);
	else if (cause !== undefined) target.cause = scrubJsonValue(cause, known);
}

const CODE_PATTERN =
	/\b(E[A-Z]{3,}[A-Z_]*|ERR_[A-Z0-9_]+|CERT_[A-Z_]+|UNABLE_TO_[A-Z_]+|[A-Z_]*SELF_SIGNED[A-Z_]*|UND_ERR_[A-Z_]+)\b/;

function errorCode(error: unknown): string | undefined {
	const pick = (value: unknown): string | undefined =>
		typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(value) ? value : undefined;
	if (error && typeof error === 'object') {
		const e = error as { code?: unknown; cause?: { code?: unknown }; message?: unknown };
		const direct = pick(e.code) ?? pick(e.cause?.code);
		if (direct) return direct;
		if (typeof e.message === 'string') {
			const m = CODE_PATTERN.exec(e.message);
			if (m) return m[1];
		}
	}
	return undefined;
}

function isTimeout(code: string | undefined, error: unknown): boolean {
	if (
		code === 'ETIMEDOUT' ||
		code === 'ECONNABORTED' ||
		code === 'ESOCKETTIMEDOUT' ||
		code === 'UND_ERR_CONNECT_TIMEOUT' ||
		code === 'UND_ERR_HEADERS_TIMEOUT'
	) {
		return true;
	}
	const message =
		error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
			? (error as { message: string }).message
			: '';
	return /\btime(d)?\s?out\b/i.test(message);
}

function isCertificateCode(code: string): boolean {
	return (
		code.startsWith('CERT_') ||
		code.startsWith('ERR_TLS_') ||
		code.startsWith('UNABLE_TO_') ||
		code.includes('SELF_SIGNED') ||
		code === 'ERR_SSL_WRONG_VERSION_NUMBER'
	);
}

/**
 * Fixed sentence for a request that failed without an HTTP status. Names the
 * error code (for example ENOTFOUND); never repeats the host or the URL.
 */
export function networkFailureText(error: unknown): string {
	const code = errorCode(error);
	const tag = code ? ` (${code})` : '';
	if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
		return `Horizon host not found${tag}. Check the Horizon URL in the credential.`;
	}
	if (code === 'ECONNREFUSED') {
		return `Horizon refused the connection${tag}. Check the Horizon URL in the credential and that the server is running.`;
	}
	if (isTimeout(code, error)) {
		return `Horizon did not answer in time${tag}. Try again, or check the Horizon URL in the credential.`;
	}
	if (code === 'ECONNRESET' || code === 'EPIPE') {
		return `Horizon closed the connection${tag}. Try again.`;
	}
	if (code && isCertificateCode(code)) {
		return `Horizon TLS certificate was not accepted${tag}. Check the Horizon URL in the credential.`;
	}
	return `Horizon request failed (network error${code ? `, ${code}` : ''}).`;
}
