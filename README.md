# @elitelephant/n8n-nodes-stellar

Community nodes for [Stellar](https://stellar.org/) on [n8n](https://n8n.io/): **Stellar**, **Stellar Signer**, and **Stellar Trigger**.

- npm published: `@elitelephant/n8n-nodes-stellar` **0.0.2** (signing still deferred on that cut)
- This checkout: **0.0.3** local (Build Payment + within-policy Sign + refuse; **not** published; **not** `0.1.0`)
- Repository: https://github.com/elitelephant/n8n-nodes-stellar-package

## Install

```bash
npm install @elitelephant/n8n-nodes-stellar
```

Or install from the community nodes UI in n8n using that package name. That installs the **published** npm cut (**0.0.2** today). For Build + Sign + refuse, use this repo’s **0.0.3** local build (see `package.json` / `EVIDENCE.md`). Do not treat local 0.0.3 as published.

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
- CI: `.github/workflows/ci.yml` (lint → build → XDR parity → test → community scanner).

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
- Before any signing: emptiness **B** (Maximum Amounts **or** Allowed Destinations empty **or** Maximum Fee blank/zero) → refuse on every path (**1D**, including human and AI-tool). Stable English *why* in the error message.
- Tool detection (**2B+C**): `isToolExecution() || name.endsWith('Tool') || rewireOutputLogTo === 'ai_tool'` when reachable (does not soften 1D refuse).
- After emptiness PASS: pin Horizon `network_passphrase` to the wallet credential → decode unsigned XDR → within-policy checks (G destinations only; no fee-bump; payment default if Allowed Operations empty; cumulative per-asset caps across the Sign run; positive Maximum Fee; `maxTime` within 3600s) → `Keypair.sign` via bundled `/base` (Keypair loaded only after policy PASS). SEP-29 `memo_required` (non-empty memo payload) is checked **before returning** a signature. Optional **Submit to Horizon** uses the same pinned Horizon URL.
- Outputs `signedXdr`, `hash`, `publicKey` — never `secretKey` / seed. Submit of already-signed XDR stays on `stellarApi` without a wallet secret.

## Develop

```bash
npm ci
npm run build
npm run lint
npm run check:xdr
npm test
npm run scan
```

## Not included yet / not claimed

- Batch / Account Create / SEP-7 / muxed Build extras / Sign Message
- CoA “clean n8n from **npm** registry” (local Docker spikes + Agent Testnet on the **0.0.3** tarball are recorded in `EVIDENCE.md` / `qa-lote6/`; publish of 0.0.3 still waits)
- Mainnet payment evidence
- npm publish of **0.0.3**
- npm publish from CI / Trusted Publisher / provenance attestations (`publish.yml` stays `if: false`; local `scan` skips provenance + attested-source)
- Tag **0.1.0** / Deliverable 2 complete (SOW PDF §6 rows still open)
