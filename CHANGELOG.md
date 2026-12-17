# Changelog

All notable changes to `@elitelephant/n8n-nodes-stellar`.
Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer](https://semver.org/).

## [Unreleased]

### Fixed
- **Signer tool texts:** the Sign tool text no longer says "without submitting", because Sign pays when its Submit to Horizon switch is on; it now says it submits only if that switch is on. The Signer's default tool description (Manual mode) now names all three operations and says which one pays. Tools already saved in Manual mode keep the text they stored; Auto mode picks up the new text. The model cannot see the switch, so the workflow owner sets it.
- **Paid hashes on every stop:** in Stop mode, every error that ends a Signer run after a payment settled now names the hashes already paid in this run and says not to re-run them, whatever raised it: a Submit to Horizon value that is not true or false, the Horizon network check or the memo check failing on a later item, an expression error, or a reject. Before, these stops named no paid hash, so re-running the workflow paid the earlier items again. Submit now keeps the list too. A Submit to Horizon value that is not true or false is a refused item under Continue On Fail, not a stop of the run.
- **Batch stop after an unused sequence number:** with Continue On Fail, an item that would submit and ends without using its sequence number now stops the later items of the batch: a reject that a ledger lookup does not find, an HTTP 429, 403 or 415 answer, `tx_too_late`, or an error raised before its submit (as before: a refusal and `tx_bad_seq`). The later items are not signed or sent, and their text names that item as the first unpaid index to rebuild from. Before, the next item was still posted, failed with `tx_bad_seq`, and the text named the wrong item. A reject found on the ledger as failed (its sequence number was used) lets the batch go on, and its text keeps Horizon's result codes (for example `tx_failed; op_underfunded`) with the hash; a reject now costs one lookup. On Submit the stop covers only later envelopes from the same source account. Sign and Submit batches were also run on n8n 2.50.9 and 3.5.5 against Testnet (the 429 answer injected by a proxy); the Submit-side stop is tested with a fake Horizon only.
- **Retry of the same envelope and Maximum Amounts:** signing the same envelope a second time in one run (Retry On Fail after an uncertain submit, or an Agent calling again with the same transaction) is no longer debited twice: before, a payment above half the limit was refused on the retry and the text suggested a new run, which could pay again. One envelope can be paid at most once; a different envelope still counts in full.
- **Same-second Builds of one payment:** Build now also moves `minTime` back by a random amount (up to about 12 days) besides the `maxTime` salt, so two Builds of the same payment in the same second almost never share a hash, also at Time Limit 3600 where the salt is 0. Before, two such runs signed one transaction and both reported success for one payment. `minTime` on built envelopes now looks older; it never makes a payment invalid.
- **Manual Trigger items are marked:** items from a manual Trigger run (Fetch Test Event, or testing the workflow by hand) carry `testEvent: true`, so a workflow can branch before any paying step; scheduled polls do not add the field. Before, the sample (a real past payment) looked like a new one, and a chained refund paid it again.
- **Error output note:** README and AGENTS.md say to read the reason from `error` and, when present, `details` in error-output mode: n8n copies the input item's fields into error items, so other top-level fields come from the input item.
- **Maximum Amounts across sub-workflows and credentials:** the budget is now one per wallet per top-level run. A sub-workflow that an AI Agent calls through a "Call n8n Workflow" tool, or that a run calls with Execute Workflow, now counts against the budget of the run that called it; before, each call was a new execution with a full budget, so three 0.6 XLM calls under a cap of 1 XLM all signed. The same wallet key under a second credential now shares the budget; before, each credential had its own. The shared budget is kept in memory in one n8n process (queue mode with workers is not tested) and in each execution's flow context, so an execution that resumes keeps its own spend; what its sub-workflows spent is lost on a restart. A top-level run releases its budget when it ends; an entry nothing used for 24 hours is dropped; when 20,000 runs hold an open budget a new run's Sign is refused rather than dropping one. A sub-workflow called by another sub-workflow counts against its direct caller. Refusal texts and the Maximum Amounts help say what shares the budget. Tested with fake n8n contexts in the unit suite.
- **Credential Test and the signing policy:** the Stellar Wallet API Test now reads every policy field with the same parser as Sign, so a policy Sign would refuse (an amount line without a number, a destination that is not an account, a misspelled operation, an asset without an issuer, Allow Message Signing as text) fails the Test with the field and line named, never the value. Before, any non-blank text passed the Test and Sign then refused it.
- **Maximum Fee floor:** Maximum Fee must be at least 100 stroops, the network minimum per operation, in the credential Test and in Sign (one rule). Before, 1 to 99 passed the Test and no transaction could ever be signed. A saved credential with Maximum Fee under 100 now shows a red Test; Sign already refused every transaction with it.
- **Time Limit above 3600:** Build refuses a Time Limit above 3600 seconds, naming the field and the limit, before it reads any account. Before, Build accepted it and Sign refused or signed depending on whether a clock second passed in between (3601 seconds: refused at once, signed a second later). A saved Build node with a Time Limit above 3600 now fails at run time; set 3600 or less. A batch of more than 450 items is told to split, since 8 seconds per item cannot fit in 3600.
- **Submit to the wrong network:** Submit refuses an envelope whose signatures do not match the Stellar API credential's network (for example a Testnet-signed envelope with a public-network credential) and sends nothing. Before, it posted the envelope to that network's Horizon. Signatures from keys the envelope does not name are left to the network. Sign, Sign with the toggle, and Sign and Submit read only the wallet credential, so an API credential for another network cannot change where they pay.
- **"Nothing was paid" after answers that are not Horizon's result:** a submit answered with HTTP 200 that is not a transaction record (empty, an HTML page, a list page, a pending status, no hash, or `successful: false`), a 200 that names another transaction's hash, a redirect, or a 400 without Horizon result codes is now uncertain: the Signer looks the hash up on the ledger and settles the item when the payment is there, or says the payment may have been paid and names the hash. Before, these answers were reported as a reject with "Nothing was paid" although the payment could have landed, and a 200 with another hash stopped with a hash-mismatch error and no lookup. Applies to Sign and Submit, Sign with the Submit to Horizon toggle, and Submit (fee-bump envelopes included). Such a run can take longer (up to five lookups). A 400 with result codes is still a reject.
- **Failed on the ledger:** when the lookup after an uncertain submit finds the transaction on the ledger as failed, the Signer now says the payment did not happen, that only the network fee was charged and that the envelope's sequence number is used, with `submitted: false` and `details.failedOnLedger: true`. Before, it said the payment may have been paid.
- **Two runs with the same sequence number:** after a timeout or a dropped connection with no record found, the text also says that another transaction from the account may have used the same sequence number (for example two runs started together), and "do not rebuild" now comes with its condition (until a lookup after the envelope's time limit shows the hash is not on the ledger).
- **Large Horizon answers:** errors, error items and Signer success items no longer copy a whole Horizon response body. A body over 2 KB is replaced by `{ truncated: true, bytes, kept, preview }`: `kept` holds `hash`, `successful`, `ledger`, `type`, `title`, `detail` and the result codes, and `preview` is the first 1 KB with secret seeds hidden before the cut. A real Horizon success answer is about 3-4 KB, so on most runs `submit.body` in a Signer item is now the short copy (`hash`, `successful` and `ledger` stay in `kept`). The outcome is still decided from the full answer, and n8n still reads the full answer into memory first. Tested with a fake n8n context and fake Horizon in the unit suite; not claimed beyond that here.
- **Failures before the items are processed under Continue:** when the Stellar node or the Stellar Signer failed before its per-item loop (a missing or deleted credential, a Horizon whose network does not match the credential, an unreachable Horizon, an invalid Signer Operation, or a parameter that could not be read), n8n passed the input items on to the Success output: a green run in which nothing was paid. With Continue and Continue (using error output) each input item now gets one error item (only `error` and `details`; for the Signer `details.refused` is true and `details.asTool` says whether it ran as a tool), so they leave through the Error output, and the error text reaches an AI Agent's tool result. In Stop mode the same error is thrown as before. A workflow that relied on the input items passing through now sees error items. Tested with a fake n8n context and fake Horizon in the unit suite; not claimed beyond that here.
- **Typed values in error texts:** error messages no longer quote what was typed into a field (Amount, Transaction Hash, Memo Type, Time Limit, Asset Issuer, Operation, the Signer's Submit to Horizon toggle and its expected Transaction Hash), and a failed request names the network error code instead of repeating the Horizon host. Before, a secret key typed into the wrong field, or used as the Horizon URL host, came back in the error, the saved execution, the n8n log and an AI Agent's tool result. Every thrown error and Continue On Fail item is also scrubbed of text that decodes as a secret seed, in any letter case, and the Signer's output guard now hides the seed and keeps the item instead of failing it, so a submitted payment keeps its hash. Text fields that hold a secret seed are refused before any request. A workflow that matched the old wording of these errors (for example the value after `Invalid amount:`) sees new text. n8n's own copy of node parameters in the workflow and the saved execution is unchanged.
- **Signer credentials per operation:** Sign, Sign with the Submit to Horizon toggle, and Sign and Submit ask for and use only the wallet credential; Submit asks for and uses only the Stellar API credential. Before, every operation required both credentials, so a Signer holding one credential could not be published, Sign with the toggle stopped at run time asking for the API credential it never used, and pasting a Signer into another n8n left an empty required picker. Signers saved with 0.0.4 publish without edits. The community scanner's one-credential rule now passes for the Signer without a disable comment, and Operation stays visible in the editor (README, Upgrade notes; also a note on checking which credential a pasted Signer got).
- **Trigger contract rows:** for an `invoke_host_function` row with several balance changes, the item now reports the change to the watched account (and, for an M-address, to its muxed id), not the first transfer or mint in the row. Before, a sender could list a large transfer or mint to another account first and the item showed that amount and asset as received. A row that pays the watched account more than once gives one item per own change (new field `asset_balance_change_index`); same-operation clawbacks and burns from the watched account are netted, as Check Paid does, and a fully clawed-back row gives no item. Check Paid and the Trigger now share one rule for which changes are the watched account's. Get Payments output is unchanged.
- **Search description:** Trigger node type renamed `stellarTrigger` → `stellarInboundTrigger` so n8n Node Creator does not pair it with `stellar` (strip-`Trigger` merge) and overwrite the Stellar action row description with the poll blurb. Display name stays **Stellar Trigger**. Workflows saved with 0.0.3 or 0.0.4 still hold the old type and show the Trigger as a "?" node after the update; run `scripts/migrate-trigger-type.mjs` (README, Upgrade notes), which rewrites the saved type and keeps each node id so the Trigger resumes from its stored position. Do not repair by deleting and re-adding or pasting the node: a new node id skips or repeats payments. Node file and class renamed to `StellarInboundTrigger` to match the type (lint).
- **Build fee vs Maximum Fee:** Empty Fee is capped at the Wallet Maximum Fee default (1000 stroops) after Horizon `suggestFee`, so default Build→Sign no longer refuses on quiet/skewed `fee_charged.p50`.
- **Example:** `examples/build-sign-basic.json` uses `sourceAccount` (Build’s parameter name).
- **Fee validation:** Build refuses Fee &lt; 100 and non-numeric Fee text with clear English errors.
- **Check Paid v1 upgrade:** typeVersion 1 keeps a flat Operation list (no Resource gate) so 0.0.2 Check Paid workflows still resolve Amount/Memo; v2 keeps Resource › Payment.
- **Check Paid dual ops:** per-execute reuse excludes by Horizon **operation id**, not only transaction hash, so two equal payments in one tx can each mark an order paid.
- **Get Account / Get Transaction errors:** humanized English messages (and status parsed from n8n’s “status code NNN” text); generic Horizon “resource at the url” detail is not preferred.
- **Submit timeout:** form POST submit uses the same ~30s default timeout as reads.
- **Pack surface:** COMPLIANCE drops personal attribution while staying honest about SOW pin/`strict`; evidence meta keys use product labels; `assert-package-controls` fails closed on banned strings in packed docs/evidence.

### Changed
- **Credential Test:** the Stellar API test is declarative: n8n sends one GET to the Horizon URL, and a URL whose root has no `network_passphrase` fails as not Horizon. The Stellar Wallet API test checks the secret key and the signing policy locally and makes no network call. Neither uses n8n's deprecated `request` helper, which the community scanner reports. The Test button no longer compares the network passphrase with Horizon, and a Wallet credential with a wrong Horizon URL or passphrase now passes it; Build, Sign, Submit and the Trigger still pin the passphrase when they run.
- **Gate:** `npm run ci` also runs `n8n-node lint`, and the SDK bundle is imported through a typed declaration, so the shipped sources carry no lint-disable comment. Checks fail if one appears, if a gate result is claimed in the README or `EVIDENCE.md` without a linked CI run, or if the SDK version named in the docs, the notices and `package.json` differ.
- **Cloud eligibility:** `n8n.strict` is `true`; `eslint.config.mjs` is the exact `@n8n/node-cli` default template (no custom ignores). Tests rewritten off banned Node builtins (`node:fs` / `path` / `url` / `module`) to source + JSON imports so default Cloud lint stays green. SDK stays **17.5.0**; see the SDK deviation label below and `COMPLIANCE.md`.
- **Behaviour:** Maximum Amounts are one budget per wallet per top-level run (see Fixed for sub-workflows and credentials). Loop turns, parallel branches and Agent tool calls in the same run share it; spend is still committed only after a successful sign. A new top-level run starts fresh. Separate top-level runs (a webhook called three times, other workflows) each get a full budget: it is not a wallet-wide total. Sign reloads spend before each dry/commit so parallel branches cannot both spend the same remainder. Docs, credential UI help, and refusal copy updated accordingly.
- **Submit:** HTTP 200 is `success` only for a transaction record with `successful: true` and this envelope's hash; any other 200 is uncertain and the hash lookup decides (see Fixed).
- **SEP-29:** payment-destination Horizon **404** refuses Sign/Submit (aligns with Build; closes TOCTOU). `createAccount` destinations omitted from SEP-29 probes.
- **SDK:** `@stellar/stellar-sdk` /base bumped **17.1.0 → 17.5.0** (CAP-84 / protocol 30). Rebundle, notices, `check:xdr`, Address smoke. Deviation from the SOW (Deliverable 1 pins the bundled SDK at 17.1.0): this package bundles 17.5.0. Pending SDF; to be raised with SDF when the evidence is sent.
- **Agent / Operation:** Operation list is **Sign**, **Sign and Submit**, and **Submit** (no placeholder option). Wallet credential maps to both Sign and Sign and Submit so the editor keeps Operation visible (n8n’s 1:1 Operation↔credential hide heuristic). Agent auto tool `action` texts are distinct for Sign (no submit), Sign and Submit (pays), and Submit (already-signed).
- **Signer batch:** After a refused item while submitting, later items abort without sign/submit (sequence gap). Messages no longer mix “may have been paid” with “rebuild”.
- **Submit errors:** User-visible reject messages include Horizon `extras.result_codes` (e.g. `op_underfunded`) and the hash; definitive rejects say nothing was paid.
- **Build/Sign races:** Build salts `maxTime` so same-second equal Builds get distinct hashes; submit pre-looks up the hash and fail-closes duplicates already on ledger (not a second success).
- **Long batches:** Build hard-refuses when Time Limit cannot cover the multi-item batch; Sign+submit refuses before sign when the remaining window is too small and aborts the rest.
- **Trigger:** Migrate 0.0.4 `paymentCursor` without `paymentCursorScope` when Account ID matches (no wipe/re-bootstrap). Bootstrap catch-up is ~5 minutes (emit inbound in-window on first poll, park at tip) instead of a ~26h leave-before-tip lookback — reduces pre-publish noise and recovers multi-payment publish gaps inside the window. SAC `invoke_host_function` inbound emits with `amount`/`from`/`to`; `account_merge` gets explicit `amount: null` plus `from`/`to`. Fetch Test Event still never clears production cursor/scope.
- **Horizon URL:** `normalizeHorizonUrl` still upgrades public `http://` → `https://`, but keeps cleartext http for `localhost` / `127.0.0.1` / `::1` (local Horizon quickstart such as `http://localhost:8000`).
- **Check Paid:** **Match Any Memo** requires at least one of Received After / Since Transaction Hash / Since Cursor (fail closed). Text memo match trims both ends; Build trims text memos on write. Dedicated test: account payments 404 → `paid: false`.
- **Docs:** Upgrade notes cover 0.0.4 empty-Memo refuse and 0.0.2 v1 compat; localhost-only `http://` exception documented without weakening HTTPS success rules; Trigger/node search description is product-facing. README Docker install (`cd ~/.n8n/nodes && npm install … --legacy-peer-deps`) verified on `n8nio/n8n:2.50.9`.
- **Tests:** Check Paid paging, text memo mismatch, SAC muxed `destination_muxed_id`, pairedItem item index, submit timeout default, and v1 displayOptions covered in CI.

## [0.0.5] - 2026-12-12

Docs, evidence, and Signer/Build/Trigger controls for the tip. Version **0.0.5** in `package.json`. Confirm registry with `npm view @elitelephant/n8n-nodes-stellar version`. No Mainnet claim. Pre-release local tip every-ops matrix recorded (including sign-no-submit and SEP-29 / StrictSend / source / budget refuses on clean n8n 2.x + 3.x). Tip-pack Agent verification recorded with real OpenRouter model on 2.x + 3.x (`evidence/agent/`, community node types). Portable Signer refuse executions under `evidence/signer-refuse/`.

### Added
- `CREDENTIALS.md` — `stellarApi` / `stellarWalletApi`, policy minimum, StrictSend same-asset note, wallet source / Build pin / `minTime`, and what must not appear in outputs.
- Package `AGENTS.md` — Stellar / Signer as AI Agent tools; refuse without a complete policy and stable English *why* (refuse on every path); Sign order dry → SEP-29 → commit+sign.
- `docs/next-steps.md` — short later-work note (RPC move, n8n approval, more operations). Get Payments stays listed as already in the package.
- Signer control suite: dry-before-SEP-29 order spy, multi-item budget, StrictSend refuse, StrictReceive dest cap, op.source, Build pin/`minTime`, Sign future `minTime`, submit-fail keeps `signedXdr`.
- `evidence/every-ops-matrix.md` — local tip verification (not registry) every-ops PASS summary for local tip pack on n8n 2.x + 3.x, including sign-no-submit, SEP-29 memo_required, StrictSend cross-asset, source-mismatch, and over-budget refuses.
- `evidence/agent/{2.x,3.x}/` — local tip Agent verification (OpenRouter `openai/gpt-4o-mini`, reimportable workflow + execution with community `@elitelephant/n8n-nodes-stellar.*` types and `REPLACE_*`).

- `examples/build-sign-basic.json` — importable Build → Sign (no submit) workflow with `REPLACE_*` credential ids.
- Trigger poll: Fetch Test Event sample, network-scoped cursor, publish-gap bootstrap, multi-page drain, unfunded 404 → cursor `0`, SAC inbound emit, memo join.
- `evidence/signer-refuse/` — sanitized local tip refuse executions (incomplete policy, SEP-29, path, source, budget) on 2.x + 3.x.

### Changed
- Check Paid: **Match Any Memo** (empty Memo no longer silently matches any payment); Hash/Return accept 64-hex or exact Horizon base64; pin Horizon network; refuse non-Horizon 200 bodies; 404 unfunded → `paid: false`; SAC muxed via `destination_muxed_id`; **Received After** / **Since Transaction Hash** / **Since Cursor** plus per-execute used-hash exclusion.
- Build / Check Paid: coerce numeric Amount/Memo; refuse blank Asset Code; Time Limit accepts numeric text (`"30"`); optional **Fee (Stroops)**; `suggestFee` uses `fee_charged.p50` under congestion; `http://` Horizon URLs normalize to `https://`.
- Get Payments: one item per payment, Limit 1–200, `join=transactions`, muxed filter, **Simplify** (also Get Account). Search Limit capped at 200 with a clear error.
- Continue (error output): failed items use only `error`/`details` so n8n routes to the Error branch (Stellar + Signer).
- Signer **Sign**: decode → dry policy (no spend commit; wallet G source guard before `Keypair.fromSecret`) → SEP-29 → commit spend + Keypair.sign; keep `signedXdr` when optional Horizon submit fails after a valid sign (`continueOnFail` item JSON, or `NodeApiError` body when throwing). Invalid XDR / already-signed envelopes set `refused: true`; Resource+Operation so Agent tool `action` texts differ; Operation **Sign and Submit** keeps the field visible without a placeholder option.
- Build/Sign share `MIN_TIME_SLACK_SECONDS` (`transport/minTimeSlack.ts`) for the ±60s clock window.
- Path payments: StrictReceive caps destination vs send; StrictSend refused when destination asset differs from send (delivery not capped by `destMin`).
- Source guard: transaction source and each operation source must be the wallet G. Build pins Horizon passphrase (same helper as Sign/Submit) and sets `minTime` ≈ now − 60s; Sign refuses `minTime` more than 60s ahead.
- README / COMPLIANCE / AGENTS / CREDENTIALS: Sign order, StrictSend, source, Build pin, and `minTime` aligned with that code; Submit toggle copy prefers plain Testnet/Public wording; Agent empty-tool note for older Agent versions; batch / identical-hash / fee congestion honesty.
- README Testnet table: four Horizon payments from clean n8n with npm `@elitelephant/n8n-nodes-stellar@0.0.4` (n8n 2.50.9 and 3.5.5), with stellar.expert links. Earlier local-tarball exploratory hashes are not listed here.
- `EVIDENCE.md`: tip vs npm `0.0.4`; local tip every-ops PASS table with explorer hashes and refuse-why rows; local tip Agent verification (OpenRouter real model) PASS both channels; prior registry Agent rows as stub history only; Mainnet not done; workspace QA trees are not portable public proof.
- Fixture `test/fixtures/signer-refuse-execution.json`: CI shape from registry `0.0.4` incomplete-policy refuse; comments clarify refuse (not Sign success theater) and that it is not tip Agent verification.
- `package.json` `files` includes `EVIDENCE.md`, `CREDENTIALS.md`, `AGENTS.md`, `docs/next-steps.md`, and `evidence/**` so the next npm pack can ship them. Tip vs npm status stays in `EVIDENCE.md` only. (Later Unreleased: `n8n.strict` raised to `true` with default CLI eslint — see Cloud eligibility above.)
- README Install: n8n 3.x `N8N_UNVERIFIED_PACKAGES_ENABLED`, Docker `--legacy-peer-deps`, 0.0.2 → Resource Payment upgrade note; Trigger section documents bootstrap/manual/cursor/SAC.
- Credential Test: Horizon-shaped `/` + matching `network_passphrase`; wallet also checks `S…` secret format (no seed echo).
- EVIDENCE honesty: no packed “not published yet”; build-payment hashes labeled unsigned; internal process labels scrubbed from packed evidence docs.

## [0.0.4] - 2026-12-12

### Changed
- README and COMPLIANCE no longer carry release status (published version, workflow on/off); that lives in `EVIDENCE.md` only. This cut replaces the 0.0.3 tarball copies that still said "not published" / "`publish.yml` stays `if: false`".
- README and COMPLIANCE list `check:controls` in the gate order.
- Commit-message policy: required `core.hooksPath .githooks`, shared checker `scripts/check-commit-msg.mjs`, and the same check in CI on `GITHUB_SHA`.
- Next deliverable line after this cut is **0.0.5** (not implemented here).

## [0.0.3] - 2026-12-11

### Added
- **Stellar Signer › Sign**: within-policy checks then `Keypair.sign` via bundled `/base`; optional Submit to Horizon from the wallet credential.
- CI checks: sign parity vs unbundled SDK, over-amount / bad destination reject, refuse still passes, no secret in outputs.

### Changed
- Signing is no longer a not-implemented stub. Not `0.1.0`.
- First version published from GitHub Actions (`publish.yml`, Trusted Publisher OIDC) with a provenance attestation.
- Policy hardening: incomplete policy includes a positive Maximum Fee; Allowed Operations limited to payment-shaped types (empty → `payment` only); amount caps cumulative per asset across the Sign run; refuse open-ended / over-window `maxTime` (3600s); refuse fee-bump and muxed M destinations; Horizon network pin before Sign return; SEP-29 before returning a signature (non-empty memo payload); Keypair loaded only after policy PASS; `continueOnFail` asserts no secret leak and omits `signedXdr` on pin/SEP-29/submit failure; Stellar node `version: [1, 2]` with `defaultVersion: 2`.
- CI / suite controls: `npm run check:controls` (usableAsTool surface, policy locks, submit-kind partition); Signer policy regression tests + Signer Submit fake-Horizon path; shared `test/helpers/fakeHorizon.ts`; Publish workflow: owner gate (owner actor, `main`, owner-signed commit), separate build and publish jobs (id-token only in publish), actions pinned by SHA, the same gates as CI before packing.

## Week 2

**Summary.** 0.0.3 is on npm, published from GitHub Actions with a provenance attestation and no npm token. The Stellar node builds an unsigned payment, and the Signer signs it only within the wallet credential's policy. With no policy, it refuses and says why.

**Progress vs. plan.** Milestone for the week: 0 scanner errors on both passes, with the full test suite passing. Result: the scanner passed with 0 findings, and 263 tests passed in 11 files, in public CI on the latest commit. Signing within a policy, the no-policy refusal, `usableAsTool` on the Stellar node and the Signer, and the publish with provenance were planned for week 3 and are done.

**Blockers and lessons.**
- The first publish from GitHub Actions failed: npm read `out/<tarball>` as a GitHub shorthand and tried `git ls-remote`. Fixed by publishing `./out/<tarball>`.
- The README and COMPLIANCE inside the published 0.0.3 still say "not published". The repository copies are fixed (`[Unreleased]`); the npm page shows the old text until the next version.

**Links.**
- Video: https://youtu.be/j_ug5qyzG2Q
- CI, latest run: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48902296940
- Publish run: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/runs/48899957469
- npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar

## Week 1

**Summary.** The package is public on GitHub and npm with no runtime dependencies. n8n's community scanner passed on the source and on the published files in public CI on the day of this note; for the current state see the CI run linked at the release tag.

**Progress vs. plan.** Goal for the week: a bundled build that passes the scanner on the published files. Result: passed, 0 findings, on both passes; 77 tests passing against a fake Horizon.

**Blockers and lessons.**
- The scanner rejected the bundled SDK at first: free `globalThis` uses, and one SDK string it read as a hardcoded secret. Fixed with an esbuild shim and a one-line rewrite, both documented in `COMPLIANCE.md`.
- `npm view <package> dependencies` printed `{}` while the field was declared empty. 0.0.2 drops the field, so it prints nothing.
- A publish failed with 404 because the npm login had expired. Logging in again fixed it.

**Links.**
- CI: https://github.com/elitelephant/n8n-nodes-stellar-package/actions/workflows/ci.yml
- npm: https://www.npmjs.com/package/@elitelephant/n8n-nodes-stellar

## [0.0.2] - 2026-12-09

### Changed
- `package.json` has no `dependencies` field, so `npm view` prints nothing.
- CI accepts a missing `dependencies` field and still fails on any runtime dependency.

## [0.0.1] - 2026-12-09

### Added
- **Stellar** node: Get Account, Get Payments, Get Transaction, Get Fee Stats and Check Paid.
- **Stellar Signer** node: submits a signed transaction XDR. It does not hold a secret key or sign yet.
- **Stellar Trigger** node: polls an account for new inbound payments.
- **Stellar API** credential: Horizon URL and network passphrase.
- One transport module on n8n's `httpRequest` for every Horizon call, in place of the SDK's Horizon client.
- Submit outcomes from a closed list, lookup by hash with n8n's `sleep` after an uncertain result, and the SEP-29 memo check.
- `@stellar/stellar-sdk/base` 17.1.0 bundled at build time with esbuild, so runtime `dependencies` stay empty.
- `THIRD_PARTY_NOTICES.md` and `COMPLIANCE.md`.
- CI on every push and pull request: lint, build, XDR parity, fake Horizon tests and both scanner passes.
