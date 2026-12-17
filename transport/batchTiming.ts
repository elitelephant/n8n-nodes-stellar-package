/**
 * Batch / time-window guards for Build + Sign submit (findings 26/27).
 * No runtime deps — constants only.
 */

import { HorizonTransportError } from './types';

/**
 * Minimum Time Limit (seconds) required per item in a multi-item Build when the
 * envelopes will later be Sign+submitted sequentially. Measured ~5 s/item on
 * Testnet; 8 s leaves headroom for Horizon lookup retries.
 */
export const MIN_SECONDS_PER_BATCH_ITEM = 8;

/**
 * Refuse Sign+submit when the envelope's remaining maxTime window is shorter
 * than this (seconds). Prevents mid-batch silent expiry.
 */
export const MIN_REMAINING_SUBMIT_SECONDS = 15;

/**
 * Extra seconds that may be added to maxTime for hash diversity (finding 26 / F09).
 * Salt is entropy only — not payment idempotency (F08). Same economic intent in the
 * same second can still collide when saltMax is 0 or when salts collide.
 *
 * Cap is also bounded by Sign's maxTime window ({@link SIGNER_MAX_WINDOW_SECONDS})
 * so Build never salts past what Sign will accept: saltMax =
 * min(31, max(0, 3600 − timeLimitSeconds)). Time Limit 3600 ⇒ saltMax 0 ⇒ deterministic.
 */
export const BUILD_UNIQUENESS_MAX_EXTRA_SECONDS = 31;

/**
 * Signer's maximum allowed maxTime extension from now (see checkPolicy
 * MAX_SIGN_TIME_WINDOW_SECONDS). Duplicated here so batchTiming stays free of
 * Signer imports; a contract test keeps the two equal. Build refuses a Time
 * Limit above it.
 */
export const SIGNER_MAX_WINDOW_SECONDS = 3600;

/**
 * Max uniqueness salt (seconds) for a given Build Time Limit.
 * saltMax = min(BUILD_UNIQUENESS_MAX_EXTRA_SECONDS, max(0, SIGNER_MAX_WINDOW_SECONDS − timeLimitSeconds)).
 */
export function uniquenessSaltMaxForTimeLimit(timeLimitSeconds: number): number {
	const headroom = Math.max(0, SIGNER_MAX_WINDOW_SECONDS - timeLimitSeconds);
	return Math.min(BUILD_UNIQUENESS_MAX_EXTRA_SECONDS, headroom);
}

/**
 * Uniqueness salt in [0, saltMax] for the given Time Limit (no Node globals).
 * When timeLimitSeconds ≥ {@link SIGNER_MAX_WINDOW_SECONDS}, always returns 0.
 */
export function buildUniquenessSaltSeconds(timeLimitSeconds: number): number {
	const saltMax = uniquenessSaltMaxForTimeLimit(timeLimitSeconds);
	if (saltMax <= 0) return 0;
	return Math.floor(Math.random() * (saltMax + 1));
}

/**
 * Build also moves minTime back by a random 0 … this many seconds (2^20 s, about
 * 12 days), on top of the clock slack, so two Builds of the same payment in the
 * same second almost never share a hash (at Time Limit 3600 the maxTime salt
 * is 0). Sign refuses only a minTime too far in the future; an earlier minTime
 * never makes a payment invalid. Still entropy, not idempotency: a Stellar
 * envelope has no free nonce field.
 */
export const BUILD_MIN_TIME_SPREAD_SECONDS = 2 ** 20;

/** Random minTime spread in [0, {@link BUILD_MIN_TIME_SPREAD_SECONDS}) (no Node globals). */
export function buildMinTimeSpreadSeconds(): number {
	return Math.floor(Math.random() * BUILD_MIN_TIME_SPREAD_SECONDS);
}

/** @deprecated Prefer {@link buildUniquenessSaltSeconds}(timeLimitSeconds). */
export function buildUniquenessSaltSecondsForTimeLimit(timeLimitSeconds: number): number {
	return buildUniquenessSaltSeconds(timeLimitSeconds);
}

/**
 * Hard refuse before Build when the Time Limit cannot cover sequential
 * Sign+submit of `batchSize` items.
 */
export function assertTimeLimitCoversBatch(
	timeLimitSeconds: number,
	batchSize: number,
): void {
	if (batchSize <= 1) return;
	const needed = batchSize * MIN_SECONDS_PER_BATCH_ITEM;
	if (needed > SIGNER_MAX_WINDOW_SECONDS) {
		const most = Math.floor(SIGNER_MAX_WINDOW_SECONDS / MIN_SECONDS_PER_BATCH_ITEM);
		throw new HorizonTransportError(
			`This batch has ${batchSize} items and needs at least ${needed} s (${MIN_SECONDS_PER_BATCH_ITEM} s × ${batchSize}) so Sign+submit does not expire mid-run, but Time Limit (Seconds) can be at most ${SIGNER_MAX_WINDOW_SECONDS}. Split the batch into runs of at most ${most} items, or use Loop Over Items.`,
			{ kind: 'invalid_time_bounds' },
		);
	}
	if (timeLimitSeconds < needed) {
		throw new HorizonTransportError(
			`Time Limit (Seconds) is ${timeLimitSeconds} but this batch has ${batchSize} items; need at least ${needed} s (${MIN_SECONDS_PER_BATCH_ITEM} s × ${batchSize}) so Sign+submit does not expire mid-run. Raise Time Limit, split the batch, or use Loop Over Items.`,
			{ kind: 'invalid_time_bounds' },
		);
	}
}
