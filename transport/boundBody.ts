import { scrubJsonValue, scrubSecretShapes } from './redact';

/**
 * Size bound for Horizon response bodies at the exits.
 *
 * A Horizon answer (or something in front of it) can be megabytes long. The
 * code reads the full body to decide an outcome (success hash, result codes),
 * so nothing is cut before that. Where a body leaves the code (an error, an
 * error item, a success item) it is replaced by a short copy when its JSON text
 * is over the limit. The copy keeps the fields a reader needs to see the
 * outcome. Secret seeds are hidden in the full text before it is cut, so a
 * seed split by the cut cannot leave its first characters visible.
 * Pure: no I/O, no timers.
 */

/** Bodies whose JSON text is at most this many bytes pass unchanged. */
export const BODY_BOUND_BYTES = 2048;

/** Bytes of scrubbed JSON text kept in `preview`. */
const PREVIEW_BYTES = 1024;

/** Characters kept of each string in `kept`. */
const KEPT_TEXT_CHARS = 256;

/** Entries kept of each list in `kept` (for example per-operation result codes). */
const KEPT_LIST_ITEMS = 25;

const KEPT_FIELDS = ['hash', 'successful', 'ledger', 'type', 'title', 'detail'] as const;

export type BoundedBody = {
	truncated: true;
	/** Size of the full JSON text, in bytes. */
	bytes: number;
	/** Outcome fields of an object body, when present. */
	kept?: Record<string, unknown>;
	/** The first bytes of the scrubbed JSON text. */
	preview: string;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== 'object') return false;
	const proto = Object.getPrototypeOf(value) as unknown;
	return proto === Object.prototype || proto === null;
}

function isBounded(value: unknown): boolean {
	return isPlainObject(value) && value.truncated === true && typeof value.preview === 'string';
}

function jsonText(value: unknown): string {
	if (typeof value === 'string') return value;
	try {
		return JSON.stringify(value) ?? '';
	} catch {
		return String(value);
	}
}

/** Longest prefix of `text` whose UTF-8 form fits in `maxBytes`. */
function cutToBytes(text: string, maxBytes: number): string {
	if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
	let end = Math.min(text.length, maxBytes);
	while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) end--;
	return text.slice(0, end);
}

function shorten(value: unknown, depth = 0): unknown {
	if (typeof value === 'string') return value.slice(0, KEPT_TEXT_CHARS);
	if (depth > 3) return undefined;
	if (Array.isArray(value)) {
		return value.slice(0, KEPT_LIST_ITEMS).map((v) => shorten(v, depth + 1));
	}
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value).slice(0, KEPT_LIST_ITEMS)) {
			const s = shorten(v, depth + 1);
			if (s !== undefined) out[k] = s;
		}
		return out;
	}
	return value;
}

function keptFields(body: Record<string, unknown>): Record<string, unknown> | undefined {
	const kept: Record<string, unknown> = {};
	for (const field of KEPT_FIELDS) {
		const v = body[field];
		if (v === undefined || v === null) continue;
		if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
			kept[field] = shorten(v);
		}
	}
	const extras = body.extras;
	if (isPlainObject(extras) && extras.result_codes !== undefined) {
		kept.extras = { result_codes: shorten(extras.result_codes) };
	}
	if (Object.keys(kept).length === 0) return undefined;
	return scrubJsonValue(kept) as Record<string, unknown>;
}

/**
 * The body unchanged when its JSON text is within `maxBytes`, otherwise a short
 * copy: `{ truncated: true, bytes, kept, preview }`. A body already bounded is
 * returned unchanged, so a re-wrapped error is not bounded twice.
 */
export function boundBody(value: unknown, maxBytes: number = BODY_BOUND_BYTES): unknown {
	if (value === undefined || value === null) return value;
	if (isBounded(value)) return value;
	const text = jsonText(value);
	const bytes = Buffer.byteLength(text, 'utf8');
	if (bytes <= maxBytes) return value;
	const out: BoundedBody = {
		truncated: true,
		bytes,
		preview: cutToBytes(scrubSecretShapes(text), PREVIEW_BYTES),
	};
	if (isPlainObject(value)) {
		const kept = keptFields(value);
		if (kept) out.kept = kept;
	}
	return out;
}

function boundWalk(value: unknown, maxBytes: number, seen: WeakSet<object>): unknown {
	if (Array.isArray(value)) {
		if (seen.has(value)) return value;
		seen.add(value);
		return value.map((v) => boundWalk(v, maxBytes, seen));
	}
	if (!isPlainObject(value) || isBounded(value)) return value;
	if (seen.has(value)) return value;
	seen.add(value);
	const out: Record<string, unknown> = {};
	for (const [key, v] of Object.entries(value)) {
		if (key === 'body') {
			out[key] = boundBody(v, maxBytes);
		} else if (key === 'lookup' && isPlainObject(v) && !seen.has(v)) {
			seen.add(v);
			const lookup: Record<string, unknown> = {};
			for (const [k, inner] of Object.entries(v)) {
				lookup[k] =
					k === 'transaction' ? boundBody(inner, maxBytes) : boundWalk(inner, maxBytes, seen);
			}
			out[key] = lookup;
		} else {
			out[key] = boundWalk(v, maxBytes, seen);
		}
	}
	return out;
}

/**
 * Copy of a value (an error body, error details, a submit result) in which every
 * `body` and every `lookup.transaction`, at any depth, is bounded with
 * {@link boundBody}. Other fields are kept as they are.
 */
export function boundResponseBodies(value: unknown, maxBytes: number = BODY_BOUND_BYTES): unknown {
	return boundWalk(value, maxBytes, new WeakSet());
}
