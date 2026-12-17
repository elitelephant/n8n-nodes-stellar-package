import { boundBody } from './boundBody';

/**
 * Narrow HTTP helper shape used by HorizonTransport.
 * Matches the options n8n documents for this.helpers.httpRequest.
 */
export type HttpRequestFn = (options: {
	url: string;
	method?: string;
	body?: unknown;
	qs?: Record<string, string | number | boolean | undefined>;
	headers?: Record<string, string>;
	json?: boolean;
	timeout?: number;
	returnFullResponse?: boolean;
	ignoreHttpStatusErrors?: boolean;
}) => Promise<unknown>;

/** JSON object shaped for n8n IDataObject compatibility. */
export type HorizonJson = {
	[key: string]: string | number | boolean | null | HorizonJson | HorizonJson[] | undefined;
};

/**
 * Closed list of Horizon submit outcome kinds.
 *
 * Mapping sources (Horizon docs + OpenAPI):
 * - Sync POST /transactions: 200 success, 400 failed/malformed (+ tx_bad_seq / tx_too_late), 504 timeout
 * - Async POST /transactions_async: 201 PENDING, 409 DUPLICATE, 403 disabled, 503 TRY_AGAIN_LATER / stale, 500
 * - Transport extras: 415 unsupported media (JSON body), network_error (request never classified)
 * - `not_found` is reserved for callers; hash lookup uses {@link LookupByHashResult}, not this enum value from classify
 *
 * Every kind below must appear in test/submitOutcomeMatrix.test.ts.
 */
export type SubmitOutcomeKind =
	| 'success'
	| 'transaction_failed'
	| 'transaction_malformed'
	| 'timeout'
	| 'duplicate'
	| 'pending'
	| 'try_again_later'
	| 'rate_limited'
	| 'stale_history'
	| 'submission_disabled'
	| 'server_error'
	| 'not_found'
	| 'network_error'
	| 'unsupported_media_type'
	| 'tx_bad_seq'
	| 'tx_too_late'
	| 'unknown';

/** Exhaustive array of {@link SubmitOutcomeKind} — keep in sync with the union above. */
export const ALL_SUBMIT_OUTCOME_KINDS: readonly SubmitOutcomeKind[] = [
	'success',
	'transaction_failed',
	'transaction_malformed',
	'timeout',
	'duplicate',
	'pending',
	'try_again_later',
	'rate_limited',
	'stale_history',
	'submission_disabled',
	'server_error',
	'not_found',
	'network_error',
	'unsupported_media_type',
	'tx_bad_seq',
	'tx_too_late',
	'unknown',
] as const;

/**
 * Outcomes that require hash lookup after submit.
 * Final kinds (success, failed, malformed, rate_limited, submission_disabled,
 * unsupported_media_type, not_found) must NOT appear here.
 */
export const UNCERTAIN_SUBMIT_KINDS: readonly SubmitOutcomeKind[] = [
	'timeout',
	'network_error',
	'pending',
	'try_again_later',
	'stale_history',
	'server_error',
	'duplicate',
	'tx_bad_seq',
	'tx_too_late',
	'unknown',
] as const;

/** Kinds that end the submit path without hash lookup. */
export const FINAL_SUBMIT_KINDS: readonly SubmitOutcomeKind[] = [
	'success',
	'transaction_failed',
	'transaction_malformed',
	'rate_limited',
	'submission_disabled',
	'unsupported_media_type',
	'not_found',
] as const;

export interface SubmitOutcome {
	kind: SubmitOutcomeKind;
	statusCode?: number;
	/**
	 * Full response body: the outcome is decided from it (success hash, result
	 * codes). Bounded only where it leaves the code. A `network_error` outcome
	 * carries the bounded copy of its caught error.
	 */
	body?: unknown;
	headers?: Record<string, string>;
	message: string;
}

export interface LookupByHashResult {
	found: boolean;
	statusCode?: number;
	transaction?: HorizonJson;
	successful?: boolean;
}

export class HorizonTransportError extends Error {
	readonly statusCode?: number;
	/**
	 * The response body, bounded (see `boundBody`): a stored copy for error
	 * output. No outcome decision reads it.
	 */
	readonly body?: unknown;
	readonly kind: string;

	constructor(message: string, opts: { statusCode?: number; body?: unknown; kind?: string } = {}) {
		super(message);
		this.name = 'HorizonTransportError';
		this.statusCode = opts.statusCode;
		this.body = boundBody(opts.body);
		this.kind = opts.kind ?? 'horizon_error';
	}
}

export class MemoRequiredError extends HorizonTransportError {
	constructor(destination: string) {
		super(
			`SEP-29: destination ${destination} requires a memo (config.memo_required); signing/submit blocked`,
			{ kind: 'memo_required' },
		);
		this.name = 'MemoRequiredError';
	}
}
