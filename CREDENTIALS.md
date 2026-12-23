# Credentials

This package defines two credentials. Use English field values as shown in the n8n UI. Store secrets only in credential password fields — never in node parameters, workflow JSON, or chat.

## Stellar API (`stellarApi`)

**Used by:** Stellar (reads and Build Payment), Stellar Signer › Submit (already-signed XDR; the only credential Submit asks for), Stellar Trigger.

| Field | Purpose |
|---|---|
| Horizon URL | Horizon base URL for this network (default Testnet). Cleartext `http://` upgrades to `https://` except local hosts (`localhost`, `127.0.0.1`, `::1`) — e.g. Raven/quickstart `http://localhost:8000` stays http. |
| Network Passphrase | Public network identifier. Must match that Horizon. Not a wallet secret (shown as a password field only because n8n treats `passphrase` names that way). |

No secret seed. Credential **Test** sends one GET to the Horizon URL and fails when the URL does not answer or its root has no `network_passphrase` (not Horizon). It does not compare Network Passphrase with Horizon’s; Sign/Build/Submit pin it when they run, before money moves. Check Paid **Received After** / **Since Transaction Hash** / **Since Cursor** are node parameters (not credential fields); they bound which inbound payments can count as paid. **Match Any Memo** requires at least one of those since bounds (fail closed).

## Stellar Wallet API (`stellarWalletApi`)

**Used by:** Stellar Signer › Sign, Sign with the Submit to Horizon option on (under Options on new Signer nodes), and Sign and Submit. Those operations ask for and read only this credential (its Horizon URL and network passphrase are the ones used to submit).

| Field | Purpose |
|---|---|
| Secret Key | Stellar secret seed (`S…`). Password field. Store only here. |
| Horizon URL | Horizon used by Sign (network check, memo check and Submit to Horizon) and by Sign and Submit. Same http→https rule as stellarApi (local `http://localhost:8000` kept). |
| Network Passphrase | Public network identifier; must match that Horizon. |
| Allowed Operations | One operation type per line: `payment`, `pathPaymentStrictSend`, `pathPaymentStrictReceive`, or `createAccount`. Empty → `payment` only. Other Stellar ops are always refused. StrictSend is signed only when send and destination assets are the same (delivery must be capped by Maximum Amounts). |
| Maximum Amounts | Highest amount per asset this wallet may send in one **top-level run**, one per line (`XLM=100` or `CODE:ISSUER=100`). An asset without a line is refused. All Sign items, Loop turns, parallel branches, Agent tool calls and sub-workflows called from that run (an Agent "Call n8n Workflow" tool included) share one budget, and so do other credentials that hold the same wallet key (each credential checks its own limit against that shared total). A new top-level run, a new chat message or another workflow starts fresh. Limits: the shared budget is kept in memory in one n8n process (queue mode with workers is not tested); after a restart an execution keeps what it signed itself, not what its sub-workflows signed; a sub-workflow called by another sub-workflow counts against its direct caller; an entry that nothing used for 24 hours is dropped. Required (non-empty). |
| Allowed Assets | Optional allow-list (`XLM` or `CODE:ISSUER` per line). Empty → any asset (still bounded by Maximum Amounts). |
| Allowed Destinations | G-addresses this wallet may pay, one per line. Muxed `M…` addresses are not signed. Required (non-empty). |
| Maximum Fee | Highest transaction fee in stroops. At least **100** (the network minimum per operation; a lower limit could never sign). Default **1000**. Build caps a blank Fee at that default so default Build→Sign works; raise this and set Fee under congestion. |
| Allow Message Signing | Reserved. Sign Message is not implemented — leave off. |

Credential **Test** checks locally, with no network call: a checksum-valid Secret Key (`S…` via StrKey — not a G-address and not a well-formed but invalid checksum), a complete policy minimum (Maximum Amounts, Allowed Destinations, and a positive Maximum Fee — same WHY family as Sign refuse), every policy field read the way Sign reads it (the same parser: amount lines, assets, destinations, operation names, Allow Message Signing as on/off, and Maximum Fee of at least 100 stroops; the message names the field and the line, never the value), and a non-empty Horizon URL and Network Passphrase. It does not reach Horizon: a wrong URL or passphrase is refused when Sign runs. It must not surface `secretKey`.

## Complete policy (Sign)

Sign requires all three before any use of the secret:

1. Maximum Amounts (non-empty)
2. Allowed Destinations (non-empty)
3. Maximum Fee (positive)

Illegible policy text fails closed (not treated as “no limit”). Prefer static credential fields; expressions that resolve policy values are an expression risk — the node enforces whatever the expression resolves to.

Sign also requires the envelope’s transaction source and each operation source (when set) to be the wallet’s G-address. Build pins Horizon’s network passphrase and sets `minTime` at least 60 seconds before now (moved back by a further random amount); Sign refuses envelopes whose `minTime` is more than 60 seconds ahead of now.

## Must not appear in outputs

Never put these in node JSON, Agent tool results, execution exports, logs, tests, or docs:

- `secretKey` / wallet seed (`S…`)
- Raw credential dumps

Sign success JSON includes at least `signedXdr`, `hash`, and `publicKey` (also `source`, `fee`, `operationCount`, `networkPassphrase`, `refused`, `asTool`, `submitted` — never `secretKey`). On incomplete-policy refuse, Horizon pin mismatch, or SEP-29 refuse (including `continueOnFail`), the run must not return `signedXdr` and must not echo the seed. No error text quotes a memo or the Horizon host; some Build and Sign errors name a public value such as a G-address, the asset, an amount, the Time Limit, the transaction's fee, or the wallet credential's Maximum Fee and Maximum Amounts limits; text that decodes as a secret seed, in any letter case, is shown as `[value hidden]`. Keys belong only in the Wallet credential: n8n keeps its own copy of whatever is typed into a node field, in the workflow and the saved execution. After a valid sign, a Horizon submit failure still returns `signedXdr` with the submit error when `continueOnFail` is on (spend was already committed). Without `continueOnFail`, the throw carries `signedXdr`/`hash` on the `NodeApiError` body; see `COMPLIANCE.md` for the editor UI limit when that body is not shown as a normal output item.

See also `COMPLIANCE.md` (wallet policy and expression risk).
