import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  MeshWallet,
  resolvePaymentKeyHash,
  YaciProvider,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  EscrowContract,
  type EscrowParams,
  hasBundledBlueprint,
} from "./contract.js";
import { resolveNetwork } from "./node.js";

// End-to-end integration test: a full escrow create → attest → settle round-trip
// (plus a past-deadline refund) against a real local devnet (Yaci DevKit). It is
// gated so it runs ONLY when a devnet is available and the on-chain blueprint
// has been built:
//
//   • INDEXER_URL — written to ../.env by `just -f devnet/Justfile dev`, or
//     exported by the devnet's ephemeral `just test`.
//   • a bundled blueprint — produced by the on-chain `just build`.
//
// Otherwise it skips, so `just test` stays green with no devnet. This file ends
// in `.test.ts`, so it is excluded from the library build (tsconfig) and never
// reaches the importable package — only the unit-tested `contract.ts` does.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();

// When set (by the end-to-end CI smoke test), a skip is a failure — but only
// once a devnet is actually live (INDEXER_URL set). The top-level `just test`
// also runs this suite standalone with no devnet (blank INDEXER_URL) before the
// devnet phase; that skip is expected and must stay green. So strict mode fails
// only when the devnet is up yet the round-trip still can't run (e.g. the
// on-chain blueprint wasn't bundled) — a real, actionable breakage.
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Escrow round-trip on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Submit a built transaction, retrying the mempool's wallclock soft-timeout
 * (`MempoolTxTooSlow`). On a small devnet the Plutus validation can exceed
 * the mempool's soft timeout under load; the rejection is transient and the
 * same signed transaction can be resubmitted. The same `BuiltTx` is retried —
 * never a rebuilt one, whose inputs may have changed.
 */
async function submitWithRetry(
  built: { submit: () => Promise<unknown>; txHash: string },
  tries = 5,
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await built.submit();
      return;
    } catch (err) {
      const tooSlow =
        err instanceof Error && err.message.includes("MempoolTxTooSlow");
      // The TxPlanError keeps the provider's response on `cause`.
      const cause = (err as { cause?: unknown })?.cause;
      const tooSlowCause =
        typeof cause === "string" && cause.includes("MempoolTxTooSlow");
      if ((!tooSlow && !tooSlowCause) || i >= tries - 1) throw err;
      await wait(3000 * (i + 1));
    }
  }
}

/** Poll `fn` until `ok(result)` or we run out of tries. */
async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

/**
 * Wait until a submitted tx is on-chain (its outputs are queryable). The
 * indexer returns 404 for a not-yet-included tx, so tolerate errors and retry.
 */
async function confirmed(
  provider: YaciProvider,
  txHash: string,
  tries = 60,
  ms = 1000,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet — keep waiting
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

async function brewWallet(provider: YaciProvider, ada: string) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  await provider.addressTopup(address, ada);
  await poll(
    () => provider.fetchAddressUTxOs(address),
    (utxos) => utxos.length >= 1,
  );
  return { wallet, words, address };
}

(canRun ? describe : describe.skip)("Escrow round-trip on a Yaci devnet", () => {
  it("locks a vault, settles it on an attestation, and refunds an expired one", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);

    // Three throwaway wallets funded by the faucet: the sponsor locks funds,
    // the attestor publishes attestations, the beneficiary gets paid.
    const sponsor = await brewWallet(provider, "10000"); // 10,000 ADA
    const attestor = await brewWallet(provider, "100"); // 100 ADA
    const beneficiary = await brewWallet(provider, "10"); // 10 ADA

    const network = await resolveNetwork(
      {
        network: "preview",
        networkId: 0,
        provider: { kind: "yaci", url: indexerUrl, adminUrl },
        mnemonic: sponsor.words,
      },
      provider,
    );
    const contract = new EscrowContract({
      provider,
      network,
      wallet: sponsor.wallet,
    });

    const attestorVkh = resolvePaymentKeyHash(attestor.address);
    const sponsorVkh = resolvePaymentKeyHash(sponsor.address);
    const beneficiaryVkh = resolvePaymentKeyHash(beneficiary.address);

    const deadline = Date.now() + 60 * 60 * 1000; // 1 hour out
    const params: EscrowParams = {
      sponsor: { type: "key", hash: sponsorVkh },
      attestor: attestorVkh,
      subjectId: "integration-bounty-1",
      payouts: [
        {
          outcome: "approved",
          beneficiary: { type: "key", hash: beneficiaryVkh },
        },
        {
          outcome: "rejected",
          beneficiary: { type: "key", hash: sponsorVkh },
        },
      ],
      deadline,
    };

    // 1. Sponsor locks 5 ADA at the escrow script address.
    const create = await contract.createEscrow(params, { lovelace: 5_000_000n });
    await create.sign();
    await create.submit();
    await confirmed(provider, create.txHash);

    const escrowUtxos = await contract.getEscrowUtxos();
    expect(escrowUtxos.length).toBe(1);
    const escrowUtxo = escrowUtxos[0]!;

    // 2. The attestor publishes an "approved" attestation for the subject.
    //    Anyone may create the UTxO; only the attestor's key can spend it.
    const attest = await contract.issueAttestation({
      attestorAddress: attestor.address,
      subjectId: "integration-bounty-1",
      outcome: "approved",
    });
    await attest.sign();
    await attest.submit();
    await confirmed(provider, attest.txHash);

    const attestationUtxo = await contract.findAttestationUtxo(
      attestor.address,
      "integration-bounty-1",
      "approved",
    );
    expect(attestationUtxo, "attestation UTxO should be found").toBeDefined();

    // 3. Settle: the sponsor pays, the attestor co-signs, the beneficiary is
    //    paid the whole vault.
    const settle = await contract.settleEscrow({
      escrowUtxo,
      attestationUtxo: attestationUtxo!,
      outcome: "approved",
      payoutAddress: beneficiary.address,
    });
    await settle.sign({ signers: [sponsor.wallet, attestor.wallet] });
    await submitWithRetry(settle);
    await confirmed(provider, settle.txHash);

    // The vault is gone and the attestation was consumed.
    await poll(
      () => contract.getEscrowUtxos(),
      (utxos) => utxos.length === 0,
    );
    const attestorUtxos = await provider.fetchAddressUTxOs(attestor.address);
    expect(
      attestorUtxos.some((u) => u.output.plutusData !== undefined),
      "the attestation UTxO should have been consumed",
    ).toBe(false);

    // 4. A second escrow with an already-passed deadline refunds to the
    //    sponsor — permissionlessly, after the deadline.
    const expired: EscrowParams = {
      ...params,
      subjectId: "integration-bounty-expired",
      deadline: Date.now() - 1000,
    };
    const create2 = await contract.createEscrow(expired, { lovelace: 3_000_000n });
    await create2.sign();
    await create2.submit();
    await confirmed(provider, create2.txHash);

    const escrowUtxos2 = await contract.getEscrowUtxos();
    expect(escrowUtxos2.length).toBe(1);

    const refund = await contract.refundEscrow({
      escrowUtxo: escrowUtxos2[0]!,
      refundAddress: sponsor.address,
    });
    await refund.sign();
    await submitWithRetry(refund);
    await confirmed(provider, refund.txHash);
    expect(refund.txHash).toMatch(/^[0-9a-f]{64}$/);
  }, 300_000);
});
