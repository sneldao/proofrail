import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import {
  KoiosProvider,
  MeshWallet,
  resolvePaymentKeyHash,
} from "@meshsdk/core";

import {
  decodeEscrowDatum,
  EscrowContract,
  type EscrowParams,
} from "../src/contract.js";

// End-to-end smoke test of the deployed preprod validator: one mnemonic
// wallet plays sponsor, attestor and beneficiary (the on-chain rules are
// unchanged — the attestor is just a designated key hash). Runs the full
// lifecycle — create → attest → settle → refund — and prints every tx hash.
//
//   cd off-chain && npx tsx scripts/e2e-preprod.ts
//
// MNEMONIC comes from ../.env.local (gitignored) or the environment. Needs a
// few ADA of tADA for fees plus the locked vaults.

const here = dirname(fileURLToPath(import.meta.url));
for (const path of [join(here, "../.env.local"), join(here, "../../.env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const mnemonic = (process.env.MNEMONIC ?? "").trim();
if (!mnemonic) {
  console.error("MNEMONIC is required (off-chain/.env.local or environment)");
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function confirmed(provider: KoiosProvider, txHash: string) {
  for (let i = 0; i < 60; i++) {
    try {
      await provider.fetchTxInfo(txHash);
      return;
    } catch {
      /* indexer lag */
    }
    await sleep(5000);
  }
  throw new Error(`tx ${txHash} was not confirmed on preprod in time`);
}

async function submit(provider: KoiosProvider, built: { sign(): Promise<unknown>; submit(): Promise<string>; txHash: string }) {
  await built.sign();
  await built.submit();
  await confirmed(provider, built.txHash);
  return built.txHash;
}

async function main() {
  const provider = new KoiosProvider("preprod");
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic.split(/\s+/) },
  });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const vkh = resolvePaymentKeyHash(address);

  const contract = new EscrowContract({ provider, network: "preprod", wallet });
  const subjectId = `preprod-e2e-${Date.now()}`;

  console.log("wallet:          ", address);
  console.log("escrow address:  ", contract.getEscrowAddress());
  console.log("subject:         ", subjectId);

  // 1. Lock a 2 ADA vault; settle it against an "approved" attestation.
  const params: EscrowParams = {
    sponsor: { type: "key", hash: vkh },
    attestor: vkh,
    subjectId,
    payouts: [
      { outcome: "approved", beneficiary: { type: "key", hash: vkh } },
      { outcome: "rejected", beneficiary: { type: "key", hash: vkh } },
    ],
    deadline: Date.now() + 2 * 60 * 60 * 1000,
  };

  const createHash = await submit(provider, await contract.createEscrow(params, { lovelace: 2_000_000n }));
  console.log("create:          ", createHash);

  const attestHash = await submit(
    provider,
    await contract.issueAttestation({ attestorAddress: address, subjectId, outcome: "approved" }),
  );
  console.log("attest:          ", attestHash);

  const escrowUtxo = (await contract.getEscrowUtxos()).find(
    (u) => decodeEscrowDatum(u)?.subjectId === subjectId,
  );
  const attestationUtxo = await contract.findAttestationUtxo(address, subjectId, "approved");
  if (!escrowUtxo || !attestationUtxo) throw new Error("UTxOs not found after create+attest");

  const settleHash = await submit(
    provider,
    await contract.settleEscrow({
      escrowUtxo,
      attestationUtxo,
      outcome: "approved",
      payoutAddress: address,
    }),
  );
  console.log("settle:          ", settleHash);

  // 2. A past-deadline vault refunds to the sponsor, permissionlessly.
  const expired: EscrowParams = { ...params, subjectId: `${subjectId}-expired`, deadline: Date.now() - 1000 };
  const create2Hash = await submit(provider, await contract.createEscrow(expired, { lovelace: 2_000_000n }));
  console.log("create (expired):", create2Hash);

  const escrowUtxo2 = (await contract.getEscrowUtxos()).find(
    (u) => decodeEscrowDatum(u)?.subjectId === `${subjectId}-expired`,
  );
  if (!escrowUtxo2) throw new Error("expired escrow UTxO not found");

  const refundHash = await submit(
    provider,
    await contract.refundEscrow({ escrowUtxo: escrowUtxo2, refundAddress: address }),
  );
  console.log("refund:          ", refundHash);

  console.log("\npreprod escrow e2e complete — all four transactions confirmed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
