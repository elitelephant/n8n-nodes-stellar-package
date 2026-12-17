import { boundResponseBodies } from '../../transport/boundBody';
import { scrubJsonValue, scrubSecretShapes } from '../../transport/redact';

/**
 * n8n "Continue (using error output)" only routes an item to the Error branch when
 * every top-level json key is in { error, message, details } (n8n-core workflow-execute).
 * Extra keys such as kind / statusCode / body / refused keep the item on Success.
 *
 * Put recovery fields (kind, statusCode, body, signedXdr, hash, refused, asTool) under details.
 *
 * The message and every string under details (Horizon bodies included, at any
 * depth) pass the secret scrub; envelope and hash fields are left as they are.
 * Then every `body` and `lookup.transaction` under details is size-bounded
 * (see `boundBody`).
 */
export const CONTINUE_FAIL_ERROR_KEYS = ['error', 'message', 'details'] as const;

export type ContinueFailErrorJson = {
	error: string;
	message?: string;
	details?: Record<string, unknown>;
};

export function continueFailErrorJson(
	message: string,
	details?: Record<string, unknown>,
): ContinueFailErrorJson {
	const out: ContinueFailErrorJson = { error: scrubSecretShapes(message) };
	if (details) {
		const scrubbed: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(details)) {
			if (v !== undefined) scrubbed[k] = scrubJsonValue(v);
		}
		// Scrub first, then bound every Horizon body and lookup record (at any depth).
		const cleaned = boundResponseBodies(scrubbed) as Record<string, unknown>;
		if (Object.keys(cleaned).length > 0) {
			out.details = cleaned;
		}
	}
	return out;
}

/** True when a continueOnFail item json would route to n8n's Error branch. */
export function isContinueFailErrorShape(json: Record<string, unknown>): boolean {
	return Object.keys(json).every((k) =>
		(CONTINUE_FAIL_ERROR_KEYS as readonly string[]).includes(k),
	);
}
