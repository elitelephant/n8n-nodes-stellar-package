# Using Stellar nodes as AI Agent tools

English only (node UI, errors, and this file). Stellar and Stellar Signer declare `usableAsTool`. Stellar Trigger does not.

## Stellar (read / build)

Credential: `stellarApi` (no secret).

Typical Agent use:

1. Get an account or payments.
2. **Payment › Build** → unsigned `transactionXdr`.
3. Hand that XDR to **Stellar Signer › Sign**.

Build never holds a secret. Muxed build extras, Batch, Account Create, and SEP-7 are not included.

## Stellar Signer › Sign

Credential: `stellarWalletApi` (secret + policy + Horizon).

Before any signing, the node requires a **complete policy**:

- Maximum Amounts (non-empty)
- Allowed Destinations (non-empty)
- Maximum Fee (positive stroops)

If any of those is missing, Sign **refuses on every path** (human run and Agent tool) and returns a stable English *why* — for example:

> Signing refused: wallet credential has no policy. Maximum Amounts, Allowed Destinations, and Maximum Fee (non-zero) must all be set.

Incomplete policy refuses always, not only when the run is detected as a tool (stricter than a tool-only refuse). Tool detection is still recorded for checks; it does not soften refuse.

After the minimum passes: Horizon network pin → within-policy checks → sign with bundled `/base` → SEP-29 before returning a signature. Optional **Submit to Horizon** uses the wallet Horizon URL. Outputs: `signedXdr`, `hash`, `publicKey` — never the seed.

## Stellar Signer › Submit

Credential: `stellarApi` only. Submits already-signed XDR. No wallet secret on this path.

## Agent checklist

1. Create `stellarApi` and (for Sign) `stellarWalletApi` with a complete policy.
2. Pass the credential test (Horizon reachability).
3. Build unsigned XDR with Stellar, then Sign within policy.
4. If Sign refuses, read the English message, fix the credential or the XDR, and retry — do not paste the secret into the workflow.

Full field list: `CREDENTIALS.md`. Packaging and transport notes: `COMPLIANCE.md`.
