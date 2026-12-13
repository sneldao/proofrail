import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import {
  KoiosProvider,
  MeshWallet,
  pubKeyAddress,
  resolvePaymentKeyHash,
  serializeAddressObj,
} from "@meshsdk/core";

import { EscrowContract, type EscrowParams } from "../src/contract.js";

// Seeds the preprod rail with demo escrows for the frontend: one open vault
// with an "approved" attestation aboard, and one already past deadline so the
// REFUND DUE state is visible. Idempotent-ish — subject ids are fixed, so
// re-running creates duplicates; check the rail first.
//
//   cd off-chain && npx tsx scripts/demo-seed.ts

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

  const base: EscrowParams = {
    sponsor: { type: "key", hash: vkh },
    attestor: vkh,
    subjectId: "",
    payouts: [
      { outcome: "approved", beneficiary: { type: "key", hash: vkh } },
      { outcome: "rejected", beneficiary: { type: "key", hash: vkh } },
    ],
    deadline: 0,
  };

  // 1. Open vault, proof aboard.
  const open: EscrowParams = {
    ...base,
    subjectId: "bounty-ui-demo",
    deadline: Date.now() + 24 * 3_600_000,
  };
  const c1 = await contract.createEscrow(open, { lovelace: 5_000_000n });
  await c1.sign();
  await c1.submit();
  await confirmed(provider, c1.txHash);
  console.log("open escrow:  ", c1.txHash);

  // Publish at the attestor's *enterprise* address, not the wallet base
  // address: the validator only checks the payment credential, and the
  // frontend's public rail view scans the enterprise address derived from
  // the attestor key hash — a base-address attestation would be invisible
  // to anyone who hasn't connected that wallet.
  const enterprise = serializeAddressObj(pubKeyAddress(vkh), 0);
  const a1 = await contract.issueAttestation({
    attestorAddress: enterprise,
    subjectId: "bounty-ui-demo",
    outcome: "approved",
  });
  await a1.sign();
  await a1.submit();
  await confirmed(provider, a1.txHash);
  console.log("attestation:  ", a1.txHash);

  // 2. Expired vault → REFUND DUE.
  const expired: EscrowParams = {
    ...base,
    subjectId: "grant-expired-demo",
    deadline: Date.now() - 60_000,
  };
  const c2 = await contract.createEscrow(expired, { lovelace: 3_000_000n });
  await c2.sign();
  await c2.submit();
  await confirmed(provider, c2.txHash);
  console.log("expired escrow:", c2.txHash);

  console.log("\nrail seeded — refresh the frontend.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
