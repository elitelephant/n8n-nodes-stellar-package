# @elitelephant/n8n-nodes-stellar

Community nodes for [Stellar](https://stellar.org/) on [n8n](https://n8n.io/): **Stellar**, **Stellar Signer**, and **Stellar Trigger**.

- Repository: https://github.com/elitelephant/n8n-nodes-stellar-package
- Changes per version: `CHANGELOG.md` in the repository. Build + within-policy Sign + refuse start at **0.0.3**; earlier versions do not sign.
- **Evidence (tip vs npm, CI, packaging):** [EVIDENCE.md on GitHub](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md) — do not infer registry status from this README alone.

## Testnet transactions

Sign+Submit hashes below are from release `0.0.4` installed from npm (2026-12-12, community-packages); the Agent rows used a stub model. The AI Agent ran with a real model (OpenRouter `x-ai/grok-4.7`) on the published 0.0.9 from npm, on n8n 2.50.9 and 3.5.5 (2026-12-23); its hashes are in `EVIDENCE.md` and its workflow and execution in `evidence/agent/`. These hashes are Testnet, not Mainnet; the Mainnet test payment of 2026-12-23 (published 0.0.8) is in `EVIDENCE.md`.

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.50.9 | `f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa) |
| Agent (stub; release 0.0.4) | 2.50.9 | `3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce) |
| Sign+Submit | 3.5.5 | `9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077) |
| Agent (stub; release 0.0.4) | 3.5.5 | `7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541) |

## Install

**Community nodes UI (self-hosted):** use package name `@elitelephant/n8n-nodes-stellar`. On **n8n 3.x**, unverified community packages are blocked until you set `N8N_UNVERIFIED_PACKAGES_ENABLED=true` (see [n8n nodes env vars](https://docs.n8n.io/hosting/configuration/environment-variables/nodes/)). n8n 2.x defaults that flag to allow installs.

**Host `npm` (when you already have build tools):**

```bash
npm install @elitelephant/n8n-nodes-stellar
```

**Official n8n Docker image:** a plain `npm install` inside the container often fails compiling `isolated-vm` (pulled via the `n8n-workflow` peer). Prefer:

```bash
cd ~/.n8n/nodes && npm install @elitelephant/n8n-nodes-stellar --legacy-peer-deps
```

Then restart n8n. Check the installed version in Community Nodes settings, or with `npm ls @elitelephant/n8n-nodes-stellar` in n8n's nodes folder.

From 0.0.3, releases are published from GitHub Actions (`.github/workflows/publish.yml`) through npm Trusted Publisher, with a provenance attestation. Verify one after install with `npm audit signatures`.

**Upgrade notes**

- **0.0.5 → 0.0.6 (optional fields in Additional Fields and Options):** new Stellar nodes are **typeVersion 3** and new Stellar Signer nodes are **typeVersion 2**. In them, optional inputs are in a collection: Stellar **Build** has **Additional Fields** with Asset Issuer, Fee (Stroops), Memo and Time Limit; **Check Paid** has **Additional Fields** with Asset Issuer, Match Any Memo, Memo, Memo Type, Received After, Search Limit, Search Max Pages, Since Cursor and Since Transaction Hash; the Signer has **Options** with Submit to Horizon on **Sign** and Transaction Hash on **Submit**. A field you do not add has the default it had before (Time Limit 300, Memo Type Text, Search Limit 50, Search Max Pages 5, Match Any Memo and Submit to Horizon off, the rest empty). **Asset Code** is now marked required (default XLM; a blank one was already refused). Behaviour is unchanged. Nodes saved with 0.0.5 or earlier keep their typeVersion (Stellar 1 or 2, Signer 1) and their layout, and run as before: nothing to migrate. If you come from 0.0.4, still run the migration command of the 0.0.4 → 0.0.5 notes. It changes only Stellar nodes of typeVersion 1 or 2 and leaves typeVersion 3 nodes alone. n8n does not move a saved node to a newer typeVersion; to use the new layout, add a new node and copy the values, including any `$fromAI()` expressions of an Agent tool. Saved nodes are not moved in place because n8n drops saved parameters that the node's version no longer defines, which would silently empty Memo, Fee, Asset Issuer or the Check Paid since bounds. Tested in the unit suite: the old layouts are compared with the 0.0.5 descriptions, saved parameters go through n8n's own parameter resolution, and Build, Check Paid, Sign and Submit give the same requests and results from both layouts against a fake Horizon.
- **0.0.2 → later (Check Paid / reads):** saved Stellar nodes stay on **typeVersion 1** (flat Operation list, no Resource). This package keeps v1 compatible so **Check Paid** still reads Amount / Memo without re-selecting Resource **Payment**. New drops use **typeVersion 2** (Resource › Operation). Prefer migrating Check Paid / Build nodes to Resource **Payment** when you edit them.
- **0.0.4 → 0.0.5 (Stellar Trigger type):** the Trigger's node type changed from `stellarTrigger` to `stellarInboundTrigger`. After the update, a workflow saved with 0.0.3 or 0.0.4 shows the Trigger as a "?" node ("not currently installed"; Install answers that the package is already installed), and a published workflow stops polling while it still shows as published. Update the package first, then run the migration, which keeps each node's name and id: n8n stores the Trigger's poll position per workflow under the node's name, so the Trigger resumes from that position. Create an n8n API key (Settings › n8n API) and, from a clone of this repository, run `N8N_URL=<your n8n URL> N8N_API_KEY=<key> node scripts/migrate-trigger-type.mjs --check` to list the affected workflows, then the same command without `--check` to migrate them. It backs up each workflow before changing it, publishes only workflows that were published, and leaves a published workflow with unpublished draft edits unchanged (publish or discard the draft, then run it again). For an exported workflow file, run it with `--file <workflow>.json` before importing. Do not repair the node by deleting and re-adding the Trigger, or by pasting it, and do not rename it: a pasted or re-added node can get another name, and a Trigger under another name starts like a first poll, so it skips payments made while it was stopped and can emit again payments from the last 5 minutes. The migration was tested with exported 0.0.3 and 0.0.4 workflow files and a fake n8n API in the unit suite, and on inactive workflows in n8n 2.50.9 and 3.5.5 (SQLite, one process); upgrading a running, published 0.0.4 install has not been run end to end.
- **0.0.4 → 0.0.5 (Get Payments and Get Account output):** 0.0.4 returned one Get Payments item per run, `{ _links, _embedded: { records } }` with up to 50 payments, and Get Account returned Horizon's full account record. Get Payments now returns one item per payment, so the step after it runs once per payment instead of once. Simplify, on by default, also applies to nodes saved with 0.0.4, so Get Account no longer returns `_links` or the `last_modified_*` fields. Until the migration runs, saved nodes already give the new output. The Trigger migration command above (`scripts/migrate-trigger-type.mjs`, with `--check` first) also handles these nodes: it turns Simplify off on each Get Payments and Get Account node saved before the update, and after each saved Get Payments node that has a next step it adds a Code step, "<node name> (0.0.4 shape)", that groups the payments back into one `{ _embedded: { records } }` item per input item, so the next step runs as many times as before. It lists the steps that read `_embedded`, `_links`, `last_modified` or `sequence_ledger` so you can check them; it does not rewrite expressions or code. Limits: an input item for which Get Payments finds no payments gives no item (0.0.4 gave a page with empty `records`); the grouped item has no `_links`; the records are this version's full rows (with the transaction joined), not byte-for-byte 0.0.4's; the step finds the Get Payments node by its name, so after renaming that node check the name in the step's code. The migration leaves a sticky note in each workflow it changes; while the note is there, a later run leaves that workflow's Get Payments and Get Account nodes alone. It changes only Stellar nodes of typeVersion 1 or 2, the versions 0.0.4 had; Get Payments and Get Account nodes added with 0.0.6 or later (typeVersion 3) are left alone. Run it once after the update, before adding or copying Get Payments or Get Account nodes of typeVersion 1 or 2: in a workflow without the note, it cannot tell such a node from one saved with 0.0.4. Tested from 0.0.4 only.
- **0.0.4 → 0.0.5 (Stellar Signer credentials):** each Signer operation asks for and uses one credential. **Sign**, Sign with the **Submit to Horizon** option on, and **Sign and Submit** use only the wallet credential (`stellarWalletApi`): its secret signs, and its Horizon URL and network passphrase are used to submit. **Submit** uses only the Stellar API credential (`stellarApi`), with no wallet secret. Signers saved with 0.0.4 (Sign, with or without the Submit to Horizon option, holding only the wallet credential, Submit holding only the API credential) need no edit: they open with one credential picker and can be published as they are. Builds of 0.0.5 made before this change asked for both credentials on every operation, and Sign with the Submit to Horizon option on stopped at run time asking for the API credential; that is gone. Reopening Signers saved with 0.0.4 was tested with the parameters 0.0.4 saved and a fake n8n context in the unit suite, and on inactive workflows in n8n 2.50.9 and 3.5.5 (SQLite, one process); upgrading a running, published 0.0.4 install has not been run end to end.
- **Pasting or importing a Signer into another n8n:** when the credentials in the pasted or imported workflow do not exist there, n8n gives each Signer the newest credential of the type that operation uses, which can be a wallet with another secret key or policy. After pasting or importing, open each Signer and check which credential it got before you publish.
- **0.0.4 → later (empty Memo):** Check Paid with an empty Memo now **fails** unless **Match Any Memo** is on (and Match Any Memo also requires a since bound). Workflows that relied on empty Memo matching any payment must set a Memo or enable Match Any Memo + Received After / Since Transaction Hash / Since Cursor.

## Nodes

| Node | Role |
|---|---|
| **Stellar** | Horizon reads, Check Paid, and **Build Payment** (unsigned XDR for native XLM or issued assets). No secret key. |
| **Stellar Signer** | **Sign** within `stellarWalletApi` policy (bundled `/base`; no submit by default). **Sign and Submit** pays via the wallet Horizon URL. **Submit** already-signed XDR via `stellarApi` (no wallet secret). |
| **Stellar Trigger** | Polls Horizon for **inbound** payments to an account and emits new ones. |

Example workflow (importable): `examples/build-sign-basic.json` (Build → Sign, no submit; uses `sourceAccount`; replace credential ids and the `REPLACE_WITH_*_G_ACCOUNT` address placeholders — no `$env` required).

Credentials: `stellarApi` (Horizon URL + network passphrase; no secret) for reads, Build and Signer **Submit**; `stellarWalletApi` (secret + policy + Horizon) for Signer **Sign** and **Sign and Submit**. Each Signer operation asks for only its own credential. Passphrase must match the Horizon network. Details: `CREDENTIALS.md`. Agent / tool use: `AGENTS.md`.

## Horizon and Stellar RPC

Network calls today go to **Horizon** through one transport on n8n’s `httpRequest` (not the SDK Horizon client). Stellar documents Horizon as nearing end-of-life in favor of **Stellar RPC** and Portfolio APIs, with no retirement date in the sources checked for this package. This package stays on Horizon for history depth, public-network hosting, and submit outcome rules already wired to Horizon. A later cut can move account state, fees, submission, and recent transactions to RPC via the same transport, keeping Horizon for history until a replacement is chosen. See `docs/next-steps.md`.

## Build Payment

- UI path: Resource **Payment** › Operation **Build**.
- Fields: Source Account, Destination, Amount and Asset Code (default `XLM`) are required. On typeVersion 3 (new nodes), Asset Issuer, Fee (Stroops), Memo and Time Limit are under **Additional Fields**; nodes saved with 0.0.5 or earlier show them at the top level (Upgrade notes).
- Builds one **unsigned** payment per item (native XLM or credit asset with issuer). Output includes `transactionXdr`, `hash`, `source`, `destination`, `amount`, `asset`, plus fee/sequence/memo helpers for Agents.
- Fee: when **Fee (Stroops)** is blank, Build uses the network's recent fee, at least 100 and at most 1000 stroops per operation. In detail: `suggestFee` = `min(max(100, last_ledger_base_fee, fee_charged.p50), 1000)` for one operation (1000 = Wallet **Maximum Fee** default). Build only has the API credential — it cannot read the wallet Maximum Fee. If the wallet Maximum Fee is **100** (or any value below the empty-Fee cap), either set **Fee (Stroops)** explicitly to ≤ Maximum Fee or raise Maximum Fee; otherwise Sign refuses the unsigned envelope. Set Fee and raise Maximum Fee together under congestion; values below 100 or non-numeric text are refused. Time bounds via `makeTimeBounds` (Time Limit seconds, default 300, at most **3600** because the Signer refuses a longer window; numeric text such as `"30"` is accepted). Pins Horizon `network_passphrase` to the credential before building. Sets `minTime` at least 60 seconds before now so minor clock skew does not yield `tx_too_early`, and moves it back by a further random amount (0 to 2^20 seconds, about 12 days) so two Builds of the same payment in the same second almost never share a hash. An earlier `minTime` never makes a payment invalid; explorers show it as the transaction's earliest valid time.
- Requires source and destination G-addresses whose accounts already exist. Issued assets require a destination trustline (issuer exempt). SEP-29 `memo_required` destinations need a text memo. Amounts and memos from numbers are coerced **without silent 7-decimal rounding** (a number that needs more than 7 fraction digits is refused the same way as the matching string). Blank Asset Code is refused (set `XLM` explicitly — empty expression results do not pay XLM). Text memos trim leading/trailing spaces on Build. Cleartext `http://` Horizon URLs upgrade to `https://` for public hosts so a 301 cannot turn POST submit into GET. **Exception:** `http://` is kept only for `localhost`, `127.0.0.1`, and `::1` (local Raven/quickstart such as `http://localhost:8000`). A Horizon on another Docker service name or LAN host is forced to `https://` — use a TLS endpoint or tunnel; this package does not weaken HTTPS success rules for those hosts.
- Multi-item Build hard-refuses when Time Limit is too small for sequential Sign+submit (about 8 s × item count; more than 450 items cannot fit in 3600 s, so split the batch). Prefer a higher Time Limit, fewer items, or Loop Over Items. Build may salt `maxTime` by up to 31 s when Time Limit leaves headroom under Sign’s 3600 s window (`saltMax = min(31, max(0, 3600 − timeLimit))`; Time Limit **3600** ⇒ salt 0), and always moves `minTime` back by a random spread (see above), also at Time Limit 3600. Both are **hash entropy only** — not payment idempotency: two same-second Builds of one payment can still share a hash, though rarely (a Stellar envelope has no free nonce field), and two runs that sign the same hash both see one payment succeed. Submit fail-closes when the hash is already on ledger (duplicate is not reported as a second payment). A unique Memo per order remains good practice.
- Muxed M-addresses, Batch, Account Create, and SEP-7 are **not** included.
- Per run, Build checks the network once, reads the suggested fee once (per fee cap) and reads each destination account once; the memo-required and trustline checks still run for every item. All items of one run share that fee read; Sign's Maximum Fee check still applies. A destination that is not found is asked again for the next item.
- This node never holds a secret; hand the unsigned XDR to **Stellar Signer › Sign**.
- **Get Account / Get Payments:** **Simplify** (default on) returns a shorter field set. Get Payments emits **one item per payment** (Limit 1–200, `join=transactions` so memo is present when Horizon provides it). For a G-address it makes one request of Limit payments.
- **Get Payments for an M-address** (a muxed customer of a G-address) returns only payments to that customer. It reads older pages of 200 payments of the G-address, newest first, until it has Limit payments to the customer or the history ends. After 20 pages (4,000 payments) without Limit payments it fails, naming how many it found, rather than return a shorter list that looks complete: lower Limit, or read the G-address and filter by muxed id. Limit counts payment operations; a contract row that pays the customer twice gives two items.

## Packaging

- No runtime `dependencies`: `package.json` has no `dependencies` field.
- `@stellar/stellar-sdk/base` **17.5.0** is bundled at build time (esbuild + `globalThis` shim; see `COMPLIANCE.md` / `THIRD_PARTY_NOTICES.md`). Deviation from the SOW (Deliverable 1 pins the bundled SDK at 17.1.0): this package bundles 17.5.0. The project keeps 17.5.0 and reports the change to SDF with the completion evidence. Reason and status: `COMPLIANCE.md`.
- `n8n.strict` is **`true`**; package ESLint is the exact `@n8n/node-cli` default (Cloud eligibility).
- Network I/O goes through n8n’s `httpRequest` (`HorizonTransport`), not the SDK Horizon client and not `setTimeout` / `setInterval` in package source.
- CI: `.github/workflows/ci.yml` runs `npm run ci` (build → lint → n8n-node lint → XDR parity → package controls → test → test:dist → check:scripts → community scanner, both passes). The result is in the CI and Publish runs (GitHub Actions) for the release commit; from 0.0.3, the npm provenance attestation of each version records that commit.

## Check Paid

- Counts only **inbound** ops to Account ID (`to` / `to_muxed` / `create_account.account`, plus SAC `asset_balance_changes` transfers).
- Muxed `M…`: decoded to `G`; requires `to === G` and matching muxed id. SAC invoke matches when Horizon exposes `destination_muxed_id` / `to_muxed_id` (unit-tested with synthetic Horizon shapes; live Testnet muxed/SAC not run). Skips `create_account` for muxed queries.
- Matches `payment`, path payments, `create_account` (G only), and `invoke_host_function` transfers (same-op clawback nets out).
- Does **not** amount-match `account_merge` (Horizon merge records have no amount).
- Native match requires `asset_type === 'native'` for payment-like ops — a credit asset coded `XLM` does not count.
- Fields: on typeVersion 3 (new nodes), everything below except Account ID, Amount and Asset Code is under **Additional Fields**; nodes saved with 0.0.5 or earlier show the same fields at the top level (Upgrade notes).
- Non-XLM assets require Asset Issuer (fail closed). Credit codes are **case-sensitive**. Issuer must be empty for XLM/native. Blank Asset Code is refused (does not mean XLM).
- Amounts compare as exact stroops. Numbers from expressions are coerced. Zero/negatives rejected. Overpay / split payments do not count as paid.
- **Memo:** empty Memo fails unless **Match Any Memo** is on. Non-empty Memo requires Memo Type (`text`/`id`/`hash`/`return`). Hash/Return accept **64 hex** or the **exact Horizon base64** value. Text memos trim ends for matching (aligned with Build).
- **Match Any Memo:** when on, at least one of **Received After** / **Since Transaction Hash** / **Since Cursor** is required (fail closed with a clear English error) so a sticky older payment cannot mark later orders paid across runs.
- **Reuse / since:** Prefer a unique Memo per order. Set **Received After** (ISO-8601 or unix seconds), **Since Transaction Hash** (prior `match.transaction_hash`), and/or **Since Cursor** (prior `match.paging_token`) so older or already-used payments cannot mark a new order paid. Within one node run, an **operation id** already returned as `paid: true` is excluded for later items (two equal payments in one transaction can each pay an order). Without those bounds (and without a unique memo), the first match in the search window can still apply to many orders across separate runs.
- Pins Horizon `network_passphrase` to the credential (same as Build/Sign). Non-Horizon 200 bodies error instead of `paid: false`. Unfunded account (404 on account payments) → `paid: false`.
- If the search window is exhausted without a match, the result is `paid: false` with `searchExhausted: true` (tunable Search Limit / Max Pages). Treat that as inconclusive, not proof of non-payment.

### Check Paid decision table (memo / 404)

| Situation | Result |
|---|---|
| Empty Memo, Match Any Memo **off** | Error (fail closed — not `paid: true`) |
| Empty Memo, Match Any Memo **on**, no since bound | Error (fail closed) |
| Empty Memo, Match Any Memo **on**, ≥1 since bound | Memo filter skipped; match amount/asset/since only |
| Account payments Horizon **404** (unfunded / missing) | `paid: false` (definite unpaid for Check Paid — not a hard node failure) |
| Non-Horizon HTTP 200 body | Error (not `paid: false`) |
| Search window exhausted, no match | `paid: false` + `searchExhausted: true` (inconclusive) |
- With **Continue (using error output)**, failed items use only `error` / `details` so n8n routes them to the Error branch.
- A failure before the items are processed (a missing or deleted credential, a Horizon whose network does not match the credential, an unreachable Horizon, an invalid Signer Operation) also gives one error item per input item under **Continue** and **Continue (using error output)**; the input items are not passed on to Success. In Stop mode the node fails with the same error as before. In 0.0.4 and earlier those input items were passed on; from 0.0.5 a workflow that relied on that sees error items instead.

## Trigger

- Emits **inbound** payments only (classic payment / path payment / `create_account` / `account_merge` / SAC `invoke_host_function` transfers). Outbound sends are filtered.
- **Contract rows** (`invoke_host_function`) can list several balance changes, some to other accounts or to other muxed ids of the same G. The item's top-level `amount`, asset, `from` and `to` come only from the change to the watched account (for an M-address, the change with its muxed id), after any same-operation clawback or burn from it. A row that pays the watched account more than once gives one item per own change: the items share the operation `id` and `paging_token` and differ in `asset_balance_change_index`, so do not remove duplicates by operation id alone. A row whose own changes are all clawed back or burned gives no item. `asset_balance_changes` stays Horizon's full list for the operation and can name other accounts; read the top-level fields to know what the watched account received.
- Cursor is keyed by Account ID **and** Horizon URL **and** network passphrase — the Horizon URL is normalized the same way as transport (public `http`→`https`, local http kept, trailing slash stripped) so equivalent credential edits do not reset the cursor. Switching Testnet ↔ Mainnet (or a different Horizon host) still resets the cursor so old history is not replayed as new.
- Unfunded accounts (Horizon 404) bootstrap to cursor `0` so the first deposit is not skipped.
- **Bootstrap (first poll, no cursor):** parks the cursor at the newest Horizon payment tip and emits inbound ops whose `created_at` is inside a **~5 minute** catch-up window (`BOOTSTRAP_CATCHUP_MS`; oldest→newest, multi-page within that window). This is **not** XDR/transaction TTL and **not** the page cap below. Older history is not replayed. On its first poll the Trigger emits inbound payments from about the last 5 minutes, including payments made before the workflow was published; a setting to emit only payments after publishing is not in this version. Aligns with n8n’s Outlook poll pattern (`lastTimeChecked || now`) plus a short Horizon catch-up so publish→first-poll deposits are less often dropped when the first scheduled poll runs soon after activate. If the first successful poll is delayed beyond ~5 minutes, gap payments older than the window are skipped; prefer a poll interval ≤ 5 minutes. n8n may also discard an activate-time staticData write before that first poll (platform) — catch-up runs on the first committed poll instead. Upgrading from **0.0.4** keeps an existing `paymentCursor` only when the Trigger keeps its node name (n8n stores the position per workflow under the node's name; use the migration in Upgrade notes, do not rename, delete and re-add, or paste the node) and Account ID is unchanged; it then writes the new scope (no wipe/re-bootstrap).
- **Bootstrap page cap:** catch-up walks at most ~20 pages × 200 ops. If that cap is hit before the 5-minute cutoff, `pollPayments` returns `incompleteBootstrap: true` — older in-window history may have been dropped. Distinct from the 5-minute catch-up window; do not widen `BOOTSTRAP_CATCHUP_MS` to “fix” page-cap loss.
- Pins Horizon `network_passphrase` on every poll (same as Build/Sign) so a Testnet↔Mainnet credential mismatch fails closed instead of emitting the wrong ledger’s payments. Switching networks still resets the cursor via scope.
- **Fetch Test Event** (manual) returns one recent inbound payment (for a contract row, its first own change) and does **not** move or clear the production cursor (or its scope), even if Account ID or credential differ for the sample.
- Items from a manual run (Fetch Test Event, or testing the workflow by hand) carry **`testEvent: true`**; items from scheduled polling never carry the field. The sample is a real past payment, so branch on `testEvent` (for example an If node) before any step that pays, such as a refund, or a manual test pays again.
- Each scheduled poll may drain multiple Horizon pages (bounded) so steady bursts after the cursor is set are not stuck at 10 ops per tick.
- Payment rows request `join=transactions` so `memo` / `memo_type` are present when Horizon provides them. Rows always expose stable `amount` / `from` / `to` aliases where possible: `create_account` maps `starting_balance`→`amount`; SAC rows map the watched account's own `asset_balance_changes` transfer/mint (see Contract rows above; `to_muxed_id` is set when the change names a muxed id, and `to_muxed` for an M-address watcher); **`account_merge` sets `from`/`to` from `account`/`into` and `amount: null`** (Horizon never publishes a merge amount).

## Submit

- Uncertain Horizon outcomes are looked up by transaction hash (see `transport/types.ts`).
- Fee-bumps look up the **inner** hash. An optional UI hash may be inner or envelope; it must match the hash derived from the XDR or submit is refused.
- SEP-29 memo checks run on G payment destinations from the XDR when required (muxed M is exempt per SEP-29; this Signer's Sign path refuses M destinations).
- **Batches.** In Stop mode, every error that stops the run after a payment settled names the hashes already paid in this run and says not to re-run them (Sign, Sign and Submit, Submit). With Continue On Fail, an item that would submit and ends without using its sequence number stops the later items of the batch: an item refused before signing, a reject that the lookup does not find on the ledger, an HTTP 429, 403 or 415 answer, `tx_bad_seq`, `tx_too_late`, or an error raised before its submit (for example an expression error). The later items are not signed or sent; their error item (`details.kind: "batch_aborted_seq_gap"`) names the first unpaid index and says to rebuild from that index on. A reject found on the ledger as failed (its sequence was used), a settled item, and an item that may have been paid let the batch go on. On **Submit**, the stop covers only later envelopes from the same source account (the inner source for a fee-bump); envelopes from other accounts go on.
- **Same envelope again.** A second Sign of the same envelope in the same run (n8n Retry On Fail after an uncertain submit, or an Agent calling the tool again with the same transaction) is checked against Maximum Amounts without its earlier debit and is not debited again: one envelope can be paid at most once. Before it is sent again, the submit looks the hash up and reports an already-landed payment as a duplicate, not a second payment.
- **Error output.** With **Continue (using error output)**, read this node's reason from `error` and, when present, `details` (for example `details.kind`; some errors, such as an envelope that cannot be decoded on Submit, carry only `error`). n8n copies the input item's fields into each error item, so other top-level fields (for example a `submit` object from an earlier Signer) come from the input item, not from this error.
- Before any lookup or POST, Submit checks that the envelope was signed for the credential's network: each signature from the transaction source, an operation source or (fee-bump) the fee source is checked against the hash for the credential's network passphrase. A signature that does not match refuses the item and nothing is sent (for example a Testnet-signed envelope with a public-network Stellar API credential). A signature from a key the envelope does not name is left to the network.

## Sign (policy + Keypair)

- UI path: Operation **Sign** with credential `stellarWalletApi` (the only credential Sign and Sign and Submit ask for and read).
- Before any signing: if Maximum Amounts is empty, Allowed Destinations is empty, or Maximum Fee is blank/zero, Sign refuses on every path (human and AI-tool). Stable English *why* in the error message.
- Tool detection: `isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'` when reachable (does not soften the incomplete-policy refuse).
- After the policy minimum passes: pin Horizon `network_passphrase` to the wallet credential → decode unsigned XDR → **dry** within-policy check (no spend commit; G destinations only; no fee-bump; payment default if Allowed Operations empty; cumulative per-asset Maximum Amounts, one budget per wallet per **top-level run**: Sign items, Loop turns, parallel branches, Agent tool calls and the sub-workflows that run calls (an Agent "Call n8n Workflow" tool included) share it, and so do other credentials that hold the same wallet key; a new top-level run, a new chat message or another workflow starts fresh (in-memory, one n8n process; see `CREDENTIALS.md`); positive Maximum Fee; `maxTime` within 3600s; non-time preconditions and absurd sequence numbers refused; transaction and operation sources must be the wallet G; `pathPaymentStrictSend` only when send and destination assets match) → SEP-29 `memo_required` (non-empty memo payload; Horizon **404** on a payment destination refuses — account must exist, same as Build) → reload the run's spend → then commit spend and `Keypair.sign` via bundled `/base` (Keypair loaded only after SEP-29). Optional **Submit to Horizon** (under **Options** on Signer typeVersion 2; at the top level on nodes saved with 0.0.5 or earlier) uses the same pinned Horizon URL; a submit failure after a valid sign still returns `signedXdr` (error item when continueOnFail is on; otherwise on the thrown `NodeApiError` body — see COMPLIANCE). Unsettled submit messages carry the hash and say not to rebuild.
- Outputs `signedXdr`, `hash`, `publicKey` — never `secretKey` / seed. Submit of already-signed XDR stays on `stellarApi` without a wallet secret.

## Develop

```bash
npm ci
npm run ci
```

### Running the tests

Run `npm run ci`. It is the whole gate, the same command CI and the publish workflow run: build, lint, n8n-node lint, XDR parity, package controls, the fake Horizon suite on the TypeScript sources (`npm test`), the same suite on the compiled `dist/` build (`npm run test:dist`), the script checks in `scripts/checks/` (`npm run check:scripts`) and the scanner. `npm test` alone runs only the first suite and skips the rest. A local `scan` lists `provenance` and `source` under `skippedChecks`: those checks need a published version.

`npm run test:mutation` (after `npm run build`) removes one guard at a time in a throwaway copy of the package and checks that the suite fails each time; survivors it may accept are listed with their reason in `test/mutation/baseline.json`. `npm run test:mutation:dry-run` only checks that every entry of `test/mutation/spec.json` still matches the source once. A scheduled workflow (`.github/workflows/mutation.yml`) is set to run the full job every Monday; it can also be started by hand.

For local commits, point Git at the package hooks (product language; no agent `Co-Authored-By` trailers):

```bash
git config core.hooksPath .githooks
```

See `CONTRIBUTING.md` for commit-message rules.

## Not included

- Batch / Account Create / SEP-7 / muxed Build extras / Sign Message

CI results, Testnet hashes, and tip vs npm live in [EVIDENCE.md](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md).
