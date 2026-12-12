# @elitelephant/n8n-nodes-stellar

Community nodes for [Stellar](https://stellar.org/) on [n8n](https://n8n.io/): **Stellar**, **Stellar Signer**, and **Stellar Trigger**.

- Repository: https://github.com/elitelephant/n8n-nodes-stellar-package
- Changes per version: `CHANGELOG.md` in the repository. Build + within-policy Sign + refuse start at **0.0.3**; earlier versions do not sign.
- **Evidence (tip vs npm, CI, packaging):** [EVIDENCE.md on GitHub](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md) — do not infer registry status from this README alone.

## Testnet transactions (exploratory)

Four successful Horizon Testnet payments from local-tarball QA (2026-12-10). **Not** installed from npm; **not** the published 0.0.3/0.0.4 registry tarball. Live proof against the registry package remains open (see `EVIDENCE.md`).

| Path | n8n | Hash | Explorer |
|---|---|---|---|
| Sign+Submit | 2.x | `4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/4624c883cc6d78e879871faccb1ba49d65f62b592fdd779af699851efbbe0d95) |
| Agent | 2.x | `0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/0d4648b533c00e3ec06a95947fc5d35ff5d5d4c598606d51fc8179e2b5c66386) |
| Sign+Submit | 3.x | `ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/ff5c5653ba16e18d4dbc2e773401429258e2892d6c57724cc43dfeec53cfc3c0) |
| Agent | 3.x | `dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0` | [stellar.expert](https://stellar.expert/explorer/testnet/tx/dea82d7b31211689a2f08b0bc561ec049c544667e19801edc92a374c59d8a1c0) |

## Install

```bash
npm install @elitelephant/n8n-nodes-stellar
```

Or install from the community nodes UI in n8n using that package name. Check the installed version in n8n's Community Nodes settings, or with `npm ls @elitelephant/n8n-nodes-stellar` in n8n's nodes folder.

From 0.0.3, releases are published from GitHub Actions (`.github/workflows/publish.yml`) through npm Trusted Publisher, with a provenance attestation. Verify one after install with `npm audit signatures`.

## Nodes

| Node | Role |
|---|---|
| **Stellar** | Horizon reads, Check Paid, and **Build Payment** (unsigned XDR for native XLM or issued assets). No secret key. |
| **Stellar Signer** | **Sign** within `stellarWalletApi` policy (bundled `/base`; optional Horizon submit). **Submit** already-signed XDR via `stellarApi` (no wallet secret). |
| **Stellar Trigger** | Polls Horizon for **inbound** payments to an account and emits new ones. |

Credentials: `stellarApi` (Horizon URL + network passphrase; no secret) for read/build/submit-signed; `stellarWalletApi` (secret + policy + Horizon) for Sign. Passphrase must match the Horizon network.

## Build Payment

- UI path: Resource **Payment** › Operation **Build**.
- Builds one **unsigned** payment per item (native XLM or credit asset with issuer). Output includes `transactionXdr`, `hash`, `source`, `destination`, `amount`, `asset`, plus fee/sequence/memo helpers for Agents.
- Fee from Horizon `fee_stats` via `suggestFee`; time bounds via `makeTimeBounds` (Time Limit seconds, default 300).
- Requires existing source and destination G-accounts. Issued assets require a destination trustline (issuer exempt). SEP-29 `memo_required` destinations need a text memo.
- Muxed M-addresses, Batch, Account Create, and SEP-7 are **not** included.
- This node never holds a secret; hand the unsigned XDR to **Stellar Signer › Sign**.

## Packaging

- No runtime `dependencies`: `package.json` has no `dependencies` field.
- `@stellar/stellar-sdk/base` **17.1.0** is bundled at build time (esbuild + `globalThis` shim; see `COMPLIANCE.md` / `THIRD_PARTY_NOTICES.md`).
- Network I/O goes through n8n’s `httpRequest` (`HorizonTransport`), not the SDK Horizon client and not `setTimeout` / `setInterval` in package source.
- CI: `.github/workflows/ci.yml` (lint → build → XDR parity → package controls → test → community scanner, both passes).

## Check Paid

- Counts only **inbound** ops to Account ID (`to` / `to_muxed` / `create_account.account`, plus SAC `asset_balance_changes` transfers on **G** queries).
- Muxed `M…`: decoded to `G`; requires `to === G` and matching muxed id. Skips `create_account` and SAC invoke (Horizon cannot attribute those to one muxed id).
- Matches `payment`, path payments, `create_account` (G only), and `invoke_host_function` transfers (G only; same-op clawback nets out).
- Does **not** amount-match `account_merge` (Horizon merge records have no amount).
- Native match requires `asset_type === 'native'` for payment-like ops — a credit asset coded `XLM` does not count.
- Non-XLM assets require Asset Issuer (fail closed). Credit codes are **case-sensitive**. Issuer must be empty for XLM/native.
- Amounts compare as exact stroops. Zero/negatives rejected. Overpay / split payments do not count as paid.
- Empty Memo = no memo filter (shared accounts may collide). Non-empty Memo requires Memo Type (`text`/`id`/`hash`/`return`).
- If the search window is exhausted without a match, the result is `paid: false` with `searchExhausted: true` (tunable Search Limit / Max Pages). Treat that as inconclusive, not proof of non-payment.

## Trigger

First poll stores the newest paging token, or `0` when the account has no payments yet, and emits nothing. Later polls emit only **inbound** newer records (so the first deposit on a new account is not skipped; outbound sends are filtered).

## Submit

- Uncertain Horizon outcomes are looked up by transaction hash (see `transport/types.ts`).
- Fee-bumps look up the **inner** hash. An optional UI hash may be inner or envelope; it must match the hash derived from the XDR or submit is refused.
- SEP-29 memo checks run on G payment destinations from the XDR when required (muxed M is exempt per SEP-29; this Signer's Sign path refuses M destinations).

## Sign (policy + Keypair)

- UI path: Operation **Sign** with credential `stellarWalletApi`.
- Before any signing: if Maximum Amounts is empty, Allowed Destinations is empty, or Maximum Fee is blank/zero, Sign refuses on every path (human and AI-tool). Stable English *why* in the error message.
- Tool detection: `isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'` when reachable (does not soften the incomplete-policy refuse).
- After the policy minimum passes: pin Horizon `network_passphrase` to the wallet credential → decode unsigned XDR → within-policy checks (G destinations only; no fee-bump; payment default if Allowed Operations empty; cumulative per-asset caps across the Sign run; positive Maximum Fee; `maxTime` within 3600s) → `Keypair.sign` via bundled `/base` (Keypair loaded only after policy PASS). SEP-29 `memo_required` (non-empty memo payload) is checked **before returning** a signature. Optional **Submit to Horizon** uses the same pinned Horizon URL.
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

Provenance of what is proven (CI, Testnet hashes, local QA vs registry tarball, tip vs npm) lives in [EVIDENCE.md](https://github.com/elitelephant/n8n-nodes-stellar-package/blob/main/EVIDENCE.md).
