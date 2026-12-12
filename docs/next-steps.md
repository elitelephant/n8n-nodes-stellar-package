# Next steps (follow-on)

Short write-up for a follow-on award. It restates the submitted SOW next-step alignment (working copy §8 ≡ PDF §7). It does not add commitments beyond that text.

## This sprint vs later rounds

This package sprint proves Stellar, Stellar Signer, and Stellar Trigger can meet n8n’s packaging rules while keeping Horizon reads, Build Payment, within-policy Sign, and submission on one `httpRequest` transport.

Out of this sprint (SOW out of scope / next-step list):

- **n8n approval.** Manual review can take weeks. Approval itself is not a sprint deliverable; if n8n approves or asks for changes inside the window, evidence can report that.
- **Stellar RPC.** Move account state, fees, submission, and recent transactions to Stellar RPC through the same transport, with a public-network RPC endpoint the user chooses. Horizon stays for history until a replacement is chosen.
- **Rest of the core.** Account Create and sponsored create, Get Payments, SEP-7 payment requests, muxed accounts, SEP-2, asset issuer info, and Message › Verify — built on that transport from the start.

## Horizon note (why not RPC yet)

Stellar documents Horizon as nearing end-of-life in favor of Stellar RPC and Portfolio APIs, with no retirement date in the sources checked for the award. This cut stays on Horizon because history windows, public-network hosting, and outcome rules already match the current nodes; the transport rewrite is what makes the later RPC move local.

## Honest limits

- Mainnet proof beyond one small public payment is out of sprint scope; do not treat Testnet explorer links as Mainnet.
- Registry status and tip-vs-npm live in `EVIDENCE.md` — not in this file.
- Publishing the SOW PDF is a separate disclosure question; this write-up does not propose it.
