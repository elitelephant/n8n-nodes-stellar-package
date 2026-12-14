/**
 * Shared fee floors/caps so Build (empty Fee) and Wallet Maximum Fee stay aligned.
 *
 * Wallet credential default Maximum Fee is {@link DEFAULT_WALLET_MAX_FEE_STROOPS}.
 * When Build leaves Fee blank, suggestFee is capped at that default (or at an
 * explicit `maxFee` passed into buildPayment) so default Build→Sign works (N2B).
 * Build’s node path only has the API credential — it cannot read the wallet
 * Maximum Fee. If the wallet Maximum Fee is below this default (e.g. 100), set
 * Fee (Stroops) explicitly or raise Maximum Fee, or Sign will refuse (F29).
 */

/** Stellar network minimum fee per operation (stroops). */
export const MIN_FEE_STROOPS = 100;

/**
 * Default Wallet Maximum Fee (stroops). Used as:
 * - `stellarWalletApi` Maximum Fee field default
 * - Build empty-Fee suggestFee cap when no override is passed
 */
export const DEFAULT_WALLET_MAX_FEE_STROOPS = 1000;
