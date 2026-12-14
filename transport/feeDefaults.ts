/**
 * Shared fee floors/caps so Build (empty Fee) and Wallet Maximum Fee stay aligned.
 *
 * Wallet credential default Maximum Fee is {@link DEFAULT_WALLET_MAX_FEE_STROOPS}.
 * When Build leaves Fee blank, suggestFee is capped at that default so Sign accepts
 * the unsigned tx without raising the policy ceiling (N2 option B).
 */

/** Stellar network minimum fee per operation (stroops). */
export const MIN_FEE_STROOPS = 100;

/**
 * Default Wallet Maximum Fee (stroops). Used as:
 * - `stellarWalletApi` Maximum Fee field default
 * - Build empty-Fee suggestFee cap when no override is passed
 */
export const DEFAULT_WALLET_MAX_FEE_STROOPS = 1000;
