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
 * Extra seconds added to maxTime (0..31) so two Builds in the same wall-clock
 * second with the same amount/memo/sequence still produce distinct hashes.
 * Concurrent identical intents then collide on sequence (one pays, one
 * tx_bad_seq) instead of both reporting success for one payment.
 */
export const BUILD_UNIQUENESS_MAX_EXTRA_SECONDS = 31;

/** Uniqueness salt in [0, BUILD_UNIQUENESS_MAX_EXTRA_SECONDS] (no Node globals). */
export function buildUniquenessSaltSeconds(): number {
	return Math.floor(Math.random() * (BUILD_UNIQUENESS_MAX_EXTRA_SECONDS + 1));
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
	if (timeLimitSeconds < needed) {
		throw new HorizonTransportError(
			`Time Limit (Seconds) is ${timeLimitSeconds} but this batch has ${batchSize} items; need at least ${needed} s (${MIN_SECONDS_PER_BATCH_ITEM} s × ${batchSize}) so Sign+submit does not expire mid-run. Raise Time Limit, split the batch, or use Loop Over Items.`,
			{ kind: 'invalid_time_bounds' },
		);
	}
}
