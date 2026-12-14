# @elitelephant/n8n-nodes-stellar

Community nodes for [Stellar](https://stellar.org/) on [n8n](https://n8n.io/): **Stellar**, **Stellar Signer**, and **Stellar Trigger**.

- Repository: https://github.com/elitelephant/n8n-nodes-stellar-package
- Changes per version: `CHANGELOG.md` in the repository. Build + within-policy Sign + refuse start at **0.0.3**; earlier versions do not sign.
- **Evidence (tip vs npm, CI, packaging):** [EVIDENCE.md on GitHub](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md) — do not infer registry status from this README alone.

## Testnet transactions

Registry `0.0.4` Sign+Submit hashes below (2026-12-12, community-packages). Tip-candidate **0.0.5** Agent CoA (real OpenRouter model, both channels) lives in `EVIDENCE.md` / `evidence/agent/` — not these demoted stub Agent rows. Not Mainnet.

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.50.9 | `f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/f7b678c50e06f5bf8c67095f3bc6997ba3fc23c23c2ec49c561a216af2e59efa) |
| Agent (stub; demoted) | 2.50.9 | `3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/3a231fdd355c31e1bff0da5111ae664ff070e11271425625031b8bb876b56fce) |
| Sign+Submit | 3.5.5 | `9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/9d716318f7168e2af6639986b917646deece24c4237ae7fd14113dc7d66c1077) |
| Agent (stub; demoted) | 3.5.5 | `7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/7f23f137bc182473640a2d3a2913accf154b4350d7fd202ad267cf2d97c31541) |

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

- **0.0.2 → later (Check Paid / reads):** saved Stellar nodes stay on **typeVersion 1** (flat Operation list, no Resource). This package keeps v1 compatible so **Check Paid** still reads Amount / Memo without re-selecting Resource **Payment**. New drops use **typeVersion 2** (Resource › Operation). Prefer migrating Check Paid / Build nodes to Resource **Payment** when you edit them.
- **0.0.4 → later (empty Memo):** Check Paid with an empty Memo now **fails** unless **Match Any Memo** is on (and Match Any Memo also requires a since bound). Workflows that relied on empty Memo matching any payment must set a Memo or enable Match Any Memo + Received After / Since Transaction Hash / Since Cursor.

## Nodes

| Node | Role |
|---|---|
| **Stellar** | Horizon reads, Check Paid, and **Build Payment** (unsigned XDR for native XLM or issued assets). No secret key. |
| **Stellar Signer** | **Sign** within `stellarWalletApi` policy (bundled `/base`; no submit by default). **Sign and Submit** pays via the wallet Horizon URL. **Submit** already-signed XDR via `stellarApi` (no wallet secret). |
| **Stellar Trigger** | Polls Horizon for **inbound** payments to an account and emits new ones. |

Example workflow (importable): `examples/build-sign-basic.json` (Build → Sign, no submit; uses `sourceAccount`; replace credential ids and set `STELLAR_SOURCE_G` / `STELLAR_DEST_G`).

Credentials: `stellarApi` (Horizon URL + network passphrase; no secret) for read/build/submit-signed; `stellarWalletApi` (secret + policy + Horizon) for Sign. Passphrase must match the Horizon network. Details: `CREDENTIALS.md`. Agent / tool use: `AGENTS.md`.

## Horizon and Stellar RPC

Network calls today go to **Horizon** through one transport on n8n’s `httpRequest` (not the SDK Horizon client). Stellar documents Horizon as nearing end-of-life in favor of **Stellar RPC** and Portfolio APIs, with no retirement date in the sources checked for this package. This package stays on Horizon for history depth, public-network hosting, and submit outcome rules already wired to Horizon. A later cut can move account state, fees, submission, and recent transactions to RPC via the same transport, keeping Horizon for history until a replacement is chosen. See `docs/next-steps.md`.

## Build Payment

- UI path: Resource **Payment** › Operation **Build**.
- Builds one **unsigned** payment per item (native XLM or credit asset with issuer). Output includes `transactionXdr`, `hash`, `source`, `destination`, `amount`, `asset`, plus fee/sequence/memo helpers for Agents.
- Fee: blank **Fee (Stroops)** → `suggestFee` = `min(max(100, last_ledger_base_fee, fee_charged.p50), 1000)` for one operation (1000 = Wallet **Maximum Fee** default), so default Build→Sign works without raising the policy ceiling. Set **Fee (Stroops)** explicitly (≥ 100, whole number) and raise Maximum Fee under congestion; values below 100 or non-numeric text are refused. Time bounds via `makeTimeBounds` (Time Limit seconds, default 300; numeric text such as `"30"` is accepted). Pins Horizon `network_passphrase` to the credential before building. Sets `minTime` about 60 seconds before now so minor clock skew does not yield `tx_too_early`.
- Requires existing source and destination G-accounts. Issued assets require a destination trustline (issuer exempt). SEP-29 `memo_required` destinations need a text memo. Amounts and memos from numbers are coerced; blank Asset Code is refused (set `XLM` explicitly — empty expression results do not pay XLM). Text memos trim leading/trailing spaces on Build. Cleartext `http://` Horizon URLs upgrade to `https://` for public hosts so a 301 cannot turn POST submit into GET. **Exception:** `http://` is kept only for `localhost`, `127.0.0.1`, and `::1` (local Raven/quickstart such as `http://localhost:8000`). A Horizon on another Docker service name or LAN host is forced to `https://` — use a TLS endpoint or tunnel; this package does not weaken HTTPS success rules for those hosts.
- Multi-item Build hard-refuses when Time Limit is too small for sequential Sign+submit (about 8 s × item count). Prefer a higher Time Limit, fewer items, or Loop Over Items. Build also salts `maxTime` slightly so two equal Builds in the same second do not share a hash; submit fail-closes when the hash is already on ledger (duplicate is not reported as a second payment). A unique Memo per order remains good practice.
- Muxed M-addresses, Batch, Account Create, and SEP-7 are **not** included.
- This node never holds a secret; hand the unsigned XDR to **Stellar Signer › Sign**.
- **Get Account / Get Payments:** **Simplify** (default on) returns a shorter field set. Get Payments emits **one item per payment** (Limit 1–200, `join=transactions` so memo is present when Horizon provides it). Muxed M-addresses keep only that customer’s inbound rows.

## Packaging

- No runtime `dependencies`: `package.json` has no `dependencies` field.
- `@stellar/stellar-sdk/base` **17.5.0** is bundled at build time (esbuild + `globalThis` shim; see `COMPLIANCE.md` / `THIRD_PARTY_NOTICES.md`). SOW pin 17.1 is superseded for CAP-84 / protocol 30.
- Network I/O goes through n8n’s `httpRequest` (`HorizonTransport`), not the SDK Horizon client and not `setTimeout` / `setInterval` in package source.
- CI: `.github/workflows/ci.yml` (lint → build → XDR parity → package controls → test → community scanner, both passes).

## Check Paid

- Counts only **inbound** ops to Account ID (`to` / `to_muxed` / `create_account.account`, plus SAC `asset_balance_changes` transfers).
- Muxed `M…`: decoded to `G`; requires `to === G` and matching muxed id. SAC invoke matches when Horizon exposes `destination_muxed_id` / `to_muxed_id`. Skips `create_account` for muxed queries.
- Matches `payment`, path payments, `create_account` (G only), and `invoke_host_function` transfers (same-op clawback nets out).
- Does **not** amount-match `account_merge` (Horizon merge records have no amount).
- Native match requires `asset_type === 'native'` for payment-like ops — a credit asset coded `XLM` does not count.
- Non-XLM assets require Asset Issuer (fail closed). Credit codes are **case-sensitive**. Issuer must be empty for XLM/native. Blank Asset Code is refused (does not mean XLM).
- Amounts compare as exact stroops. Numbers from expressions are coerced. Zero/negatives rejected. Overpay / split payments do not count as paid.
- **Memo:** empty Memo fails unless **Match Any Memo** is on. Non-empty Memo requires Memo Type (`text`/`id`/`hash`/`return`). Hash/Return accept **64 hex** or the **exact Horizon base64** value. Text memos trim ends for matching (aligned with Build).
- **Match Any Memo:** when on, at least one of **Received After** / **Since Transaction Hash** / **Since Cursor** is required (fail closed with a clear English error) so a sticky older payment cannot mark later orders paid across runs.
- **Reuse / since:** Prefer a unique Memo per order. Set **Received After** (ISO-8601 or unix seconds), **Since Transaction Hash** (prior `match.transaction_hash`), and/or **Since Cursor** (prior `match.paging_token`) so older or already-used payments cannot mark a new order paid. Within one node run, an **operation id** already returned as `paid: true` is excluded for later items (two equal payments in one transaction can each pay an order). Without those bounds (and without a unique memo), the first match in the search window can still apply to many orders across separate runs.
- Pins Horizon `network_passphrase` to the credential (same as Build/Sign). Non-Horizon 200 bodies error instead of `paid: false`. Unfunded account (404 on account payments) → `paid: false`.
- If the search window is exhausted without a match, the result is `paid: false` with `searchExhausted: true` (tunable Search Limit / Max Pages). Treat that as inconclusive, not proof of non-payment.
- With **Continue (using error output)**, failed items use only `error` / `details` so n8n routes them to the Error branch.

## Trigger

- Emits **inbound** payments only (classic payment / path payment / `create_account` / `account_merge` / SAC `invoke_host_function` transfers). Outbound sends are filtered.
- Cursor is keyed by Account ID **and** Horizon URL **and** network passphrase — the Horizon URL is normalized the same way as transport (public `http`→`https`, local http kept, trailing slash stripped) so equivalent credential edits do not reset the cursor. Switching Testnet ↔ Mainnet (or a different Horizon host) still resets the cursor so old history is not replayed as new.
- Unfunded accounts (Horizon 404) bootstrap to cursor `0` so the first deposit is not skipped.
- **Bootstrap (first poll, no cursor):** parks the cursor at the newest Horizon payment tip and emits inbound ops whose `created_at` is inside a **~5 minute** catch-up window (oldest→newest, multi-page within that window). Older history is not replayed — this replaces the previous ~26 hour “leave cursor before tip” lookback that could emit a pre-publish payment. Aligns with n8n’s Outlook poll pattern (`lastTimeChecked || now`) plus a short Horizon catch-up so publish→first-poll deposits are less often dropped when the first scheduled poll runs soon after activate. **Residual:** if the first successful poll is delayed beyond ~5 minutes, gap payments older than the window are skipped; prefer a poll interval ≤ 5 minutes. n8n may also discard an activate-time staticData write before that first poll (platform) — catch-up runs on the first committed poll instead. Upgrading from **0.0.4** keeps an existing `paymentCursor` when Account ID is unchanged and writes the new scope (no wipe/re-bootstrap).
- **Fetch Test Event** (manual) returns one recent inbound payment and does **not** move or clear the production cursor (or its scope), even if Account ID or credential differ for the sample.
- Each scheduled poll may drain multiple Horizon pages (bounded) so steady bursts after the cursor is set are not stuck at 10 ops per tick.
- Payment rows request `join=transactions` so `memo` / `memo_type` are present when Horizon provides them. Rows always expose stable `amount` / `from` / `to` aliases where possible: `create_account` maps `starting_balance`→`amount`; SAC maps the first inbound `asset_balance_changes` transfer/mint; **`account_merge` sets `from`/`to` from `account`/`into` and `amount: null`** (Horizon never publishes a merge amount).

## Submit

- Uncertain Horizon outcomes are looked up by transaction hash (see `transport/types.ts`).
- Fee-bumps look up the **inner** hash. An optional UI hash may be inner or envelope; it must match the hash derived from the XDR or submit is refused.
- SEP-29 memo checks run on G payment destinations from the XDR when required (muxed M is exempt per SEP-29; this Signer's Sign path refuses M destinations).

## Sign (policy + Keypair)

- UI path: Operation **Sign** with credential `stellarWalletApi`.
- Before any signing: if Maximum Amounts is empty, Allowed Destinations is empty, or Maximum Fee is blank/zero, Sign refuses on every path (human and AI-tool). Stable English *why* in the error message.
- Tool detection: `isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'` when reachable (does not soften the incomplete-policy refuse).
- After the policy minimum passes: pin Horizon `network_passphrase` to the wallet credential → decode unsigned XDR → **dry** within-policy check (no spend commit; G destinations only; no fee-bump; payment default if Allowed Operations empty; cumulative per-asset Maximum Amounts across the **workflow execution** — Loop turns and Agent tool calls that share the wallet credential count toward one budget; a new run starts fresh; concurrent runs are not shared; positive Maximum Fee; `maxTime` within 3600s; non-time preconditions and absurd sequence numbers refused; transaction and operation sources must be the wallet G; `pathPaymentStrictSend` only when send and destination assets match) → SEP-29 `memo_required` (non-empty memo payload; Horizon **404** on a payment destination refuses — account must exist, same as Build) → reload execution spend from flow context → then commit spend and `Keypair.sign` via bundled `/base` (Keypair loaded only after SEP-29). Optional **Submit to Horizon** uses the same pinned Horizon URL; a submit failure after a valid sign still returns `signedXdr` (error item when continueOnFail is on; otherwise on the thrown `NodeApiError` body — see COMPLIANCE). Unsettled submit messages carry the hash and say not to rebuild.
- Outputs `signedXdr`, `hash`, `publicKey` — never `secretKey` / seed. Submit of already-signed XDR stays on `stellarApi` without a wallet secret.

## Develop

```bash
npm ci
npm run build
npm run lint
npm run check:xdr
npm run check:controls
npm test
npm run scan
```

`npm run ci` runs the same gate in CI order. A local `scan` lists `provenance` and `source` under `skippedChecks`: those checks need a published version.

For local commits, point Git at the package hooks (product language; no agent `Co-Authored-By` trailers):

```bash
git config core.hooksPath .githooks
```

See `CONTRIBUTING.md` for commit-message rules.

## Not included

- Batch / Account Create / SEP-7 / muxed Build extras / Sign Message

CI results, Testnet hashes, and tip vs npm live in [EVIDENCE.md](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md).
