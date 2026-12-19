/**
 * Signer, Sign and Submit with Continue On Fail on two pre-built items with
 * consecutive sequence numbers. Item 0 is rejected by Horizon before it is
 * applied (tx_insufficient_fee) and is not on the ledger, so its sequence number
 * was not used and item 1 can no longer be applied. Item 1 is not sent, and its
 * text names index 0 as the first unpaid item. Item 0's own result is an error
 * item that names the reject code, and nothing in the output echoes the wallet
 * secret.
 *
 * Keys are generated in memory per test and never stored.
 */
import { describe, expect, it } from "vitest";
import * as sdk from "@stellar/stellar-sdk/base";

import { StellarSignerV1 } from "../nodes/StellarSigner/v1/StellarSignerV1.node";
import { TESTNET, scriptedHorizon } from "./helpers/scriptedHorizon";
import { signerContext, walletCredential } from "./helpers/signerContext";

async function runBatch() {
  const source = sdk.Keypair.random();
  const destination = sdk.Keypair.random().publicKey();
  const maxTime = Math.floor(Date.now() / 1000) + 3000;
  const xdrs = [10, 11].map((sequence) =>
    new sdk.TransactionBuilder(
      new sdk.Account(source.publicKey(), String(sequence - 1)),
      {
        fee: "100",
        networkPassphrase: TESTNET,
        timebounds: { minTime: 0, maxTime },
      },
    )
      .addOperation(
        sdk.Operation.payment({
          destination,
          asset: sdk.Asset.native(),
          amount: "1",
        }),
      )
      .build()
      .toXDR(),
  );
  const reject = {
    statusCode: 400,
    body: {
      title: "Transaction Failed",
      extras: { result_codes: { transaction: "tx_insufficient_fee" } },
    },
  };
  const http = scriptedHorizon({
    passphrase: TESTNET,
    accounts: [destination],
    submits: [reject],
  });
  const wallet = walletCredential(source, destination);
  const ctx = {
    ...signerContext({
      operation: "signAndSubmit",
      wallet,
      items: xdrs.map((xdr) => ({ xdr })),
      httpRequest: http,
      continueOnFail: true,
      parameters: { submit: false },
    }),
    getCredentials: async (name: string) =>
      name === "stellarWalletApi"
        ? wallet
        : {
            horizonUrl: "https://horizon-testnet.stellar.org",
            networkPassphrase: TESTNET,
          },
  };

  const out = await new StellarSignerV1().execute.call(ctx as never);
  const items = out[0]!.map((item) => item.json as Record<string, unknown>);
  return { items, posts: http.posts().length, secret: source.secret() };
}

describe("Sign and Submit batch with a pre-apply reject", () => {
  it("submits item 0 to Horizon, returns it as an error item that names the reject, and echoes no secret", async () => {
    const r = await runBatch();
    expect(r.posts).toBeGreaterThanOrEqual(1);
    expect(String(r.items[0]!.error)).toMatch(/tx_insufficient_fee/);
    expect(JSON.stringify(r.items)).not.toContain(r.secret);
  });

  it("does not submit item 1 after item 0 was rejected", async () => {
    const r = await runBatch();
    expect(r.items).toHaveLength(2);
    expect(r.posts, `Horizon received ${r.posts} submits`).toBe(1);
  });

  it("names index 0 as the first unpaid item in the text of item 1", async () => {
    const r = await runBatch();
    const text = String(r.items[1]!.error ?? r.items[1]!.message ?? "");
    expect(text, `item 1 text: ${text}`).toMatch(
      /\b(index|item)(es|s)?\s*0\b/i,
    );
    expect(text).not.toMatch(/\bindex 1\b/);
  });
});
