# @elitelephant/n8n-nodes-stellar

Community nodes for [Stellar](https://stellar.org/) on [n8n](https://n8n.io/): **Stellar**, **Stellar Signer**, and **Stellar Trigger**.

- npm: `@elitelephant/n8n-nodes-stellar` (version line starts at **0.0.1**; not on the registry until first publish)
- Repository: https://github.com/elitelephant/n8n-nodes-stellar-package

## Install (when published)

```bash
npm install @elitelephant/n8n-nodes-stellar
```

Or install from the community nodes UI in n8n using that package name. Until publish, build from this repo (`npm ci && npm run build`) and load the package locally.

## Nodes

| Node | Role |
|---|---|
| **Stellar** | Horizon reads and Check Paid (and related account/payment operations). No secret key. |
| **Stellar Signer** | Submits a **signed** transaction XDR to Horizon (form-urlencoded). Does not hold a secret key or sign. |
| **Stellar Trigger** | Polls Horizon for **inbound** payments to an account and emits new ones. |

Credentials: Horizon URL + network passphrase (public network id, not a secret key). Passphrase must match the Horizon network.

## Packaging

- Runtime `dependencies` are empty (`{}`).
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
- SEP-29 (muxed destination) is applied from the XDR when required.

## Develop

```bash
npm ci
npm run build
npm run lint
npm run check:xdr
npm test
npm run scan
```

## Not included yet

Secret-key signing inside the Signer, credential policy / AI-tool refuse rules, and npm publish from CI.
