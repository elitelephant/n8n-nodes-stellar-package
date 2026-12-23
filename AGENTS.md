# Using Stellar nodes as AI Agent tools

English only (node UI, errors, and this file). Stellar and Stellar Signer declare `usableAsTool`. Stellar Trigger does not.

## Stellar (read / build)

Credential: `stellarApi` (no secret).

Typical Agent use:

1. Get an account or payments.
2. **Payment › Build** → unsigned `transactionXdr`.
3. Hand that XDR to **Stellar Signer › Sign**.

Build never holds a secret. Muxed build extras, Batch, Account Create, and SEP-7 are not included. Build pins Horizon’s network passphrase to the credential and sets `minTime` at least 60 seconds before now so minor clock skew does not yield `tx_too_early`, moved back by a further random amount so two Builds of the same payment in the same second almost never share a hash.

## Stellar Signer › Sign

Credential: `stellarWalletApi` (secret + policy + Horizon). Sign and Sign and Submit use only this credential; they never read `stellarApi`.

Before any signing, the node requires a **complete policy**:

- Maximum Amounts (non-empty)
- Allowed Destinations (non-empty)
- Maximum Fee (stroops, at least 100)

If any of those is missing, Sign **refuses on every path** (human run and Agent tool) and returns a stable English *why* — for example:

> Signing refused: wallet credential has no policy. Maximum Amounts, Allowed Destinations, and Maximum Fee (non-zero) must all be set.

Incomplete policy refuses always, not only when the run is detected as a tool (stricter than a tool-only refuse). Tool detection is still recorded for checks; it does not soften refuse.

After the minimum passes: Horizon network pin → dry within-policy check (no spend commit; transaction and operation sources must be the wallet G, checked before `Keypair.fromSecret`; `pathPaymentStrictSend` only when send and destination assets match; Maximum Amounts accumulate per wallet per **top-level run** — Loop turns, parallel branches, Agent tool calls and sub-workflows called from the run (a "Call n8n Workflow" tool included) share one budget, and so do other credentials with the same wallet key; a new top-level run or a new chat message starts fresh; it is not a total across runs, so repeating a payment in later runs is not capped by it; spend reloads before each commit) → SEP-29 memo check (404 on a payment destination refuses — account must exist) → commit spend and sign with bundled `/base`. Optional **Submit to Horizon** must be a real boolean (the text `"false"` does not submit). Outputs: `signedXdr`, `hash`, `publicKey` — never the seed. A Horizon submit failure after a valid sign still returns `signedXdr` on the error item when continueOnFail is on; without it, `signedXdr` is on the thrown `NodeApiError` body (see COMPLIANCE). If submit does not settle, the error names the hash and says not to rebuild. A stop after an earlier item paid names the paid hashes and says not to re-run them. With Continue On Fail, an item that would submit and ends without using its sequence number (refused, rejected and not on the ledger, HTTP 429, 403 or 415, `tx_bad_seq`, `tx_too_late`, or an error before its submit) stops the later items: they are not signed or sent, and their text names the first unpaid index to rebuild from. Calling Sign again with the same transaction in the same run is not debited twice against Maximum Amounts; the submit looks the hash up first and reports an already-landed payment as a duplicate.

## Stellar Signer › Submit

Credential: `stellarApi` only. Submits already-signed XDR. No wallet secret on this path. An envelope signed for another network than the credential's (for example Testnet-signed, public-network credential) is refused before anything is sent.

## Agent checklist

1. Create `stellarWalletApi` with a complete policy for **Sign** and **Sign and Submit**, and `stellarApi` for Stellar reads, Build and Signer **Submit**. Each Signer operation asks for only its own credential.
2. Pass the credential test (Stellar API: the Horizon URL answers like Horizon; Stellar Wallet API: StrKey secret checksum and incomplete-policy minimum, checked locally). Neither compares the network passphrase; nodes pin it when they run.
3. Build unsigned XDR with Stellar, then use separate tools: **Sign** (its `action` says it submits to Horizon only if the submit switch is on; that switch is the **Submit to Horizon** option, which the model cannot see, so the workflow owner sets it), **Sign and Submit** (`action`: submit to Horizon — always pays after policy), and **Submit** (already-signed). Prefer **Sign and Submit** when the agent must pay; do not rely on the Submit to Horizon option of Sign alone. On new Signer nodes (typeVersion 2) the option is under **Options**.
4. If Sign refuses, read the English message, fix the credential or the XDR, and retry — do not paste the secret into the workflow.
5. On AI Agent **v1.7–v2.2**, a tool failure may return an **empty** tool result to the model (n8n behaviour; core nodes do the same). Prefer Agent **v3+**, or set On Error = Continue so the refusal text reaches the model. With Continue, a failure before the node starts on its items (for example a deleted wallet credential) also returns the error text to the model, not the node's input.
6. With On Error = Continue (using error output), read this node's reason from `error` and, when present, `details` (for example `details.kind`): n8n copies the input item's fields into error items, so other top-level fields come from the input item.
7. Get Payments defaults to **Simplify** so the tool result stays small; raise Limit only as needed (max 200).

Full field list: `CREDENTIALS.md`. Packaging and transport notes: `COMPLIANCE.md`.
