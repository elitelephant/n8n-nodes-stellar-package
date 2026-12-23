# Next steps

Planned work beyond the current package cut. Not a commitment schedule.

## In this package today

Horizon reads (Get Account, Get Payments, Get Transaction, Get Fee Stats), Check Paid, Build Payment, within-policy Sign (optional Horizon submit), Submit of already-signed XDR, and Trigger — all on one n8n `httpRequest` transport.

## Later

- **n8n community approval.** Manual review timing sits outside this package; outcomes can be noted in evidence if they arrive.
- **Stellar RPC.** Move account state, fees, submission, and recent transactions to Stellar RPC through the same transport, with a public-network RPC endpoint the user chooses. Horizon stays for history until a replacement is chosen.
- **More operations.** Account Create and sponsored create, SEP-7 payment requests, muxed accounts, SEP-2, asset issuer info, and Message › Verify.
- **Confidential Token.** A node for confidential tokens on OpenZeppelin's confidential token contracts. First a short spike: where its encrypted state can live without files, and whether its proving libraries pass n8n's scanner. Then the node.

## Horizon note

Stellar documents Horizon as nearing end-of-life in favor of Stellar RPC and Portfolio APIs, with no retirement date in the sources checked for this package. This cut stays on Horizon because history windows, public-network hosting, and submit outcomes already match the current nodes. The transport rewrite is what keeps a later RPC move local.

## Limits

- One Mainnet test payment was made on 2026-12-23 with the published 0.0.8; its hash and explorer link are in the Mainnet test payment section of `EVIDENCE.md`. Testnet explorer links elsewhere are not Mainnet.
- Registry vs build-candidate status lives in `EVIDENCE.md`.
