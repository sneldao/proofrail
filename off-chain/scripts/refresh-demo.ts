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

// Refreshes the live preprod rail: refunds the stale demo vaults
// (bounty-ui-demo, audit-contest-demo) whose deadlines passed, leaves
// grant-expired-demo as the canonical REFUND DUE consist, and locks two
// fresh 30-day vaults. Idempotent — a fresh vault is skipped if a
// non-expired vault with the same subject id is already live.
//
//   cd off-chain && npx tsx scripts/refresh-demo.ts

const here = dirname(fileURLToPath(import.meta.url));
for (const path of [join(here, "../.env.local"), join(here, "../../.env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const mnemonic = (process.env.MNEMONIC ?? "").trim();
if (!mnemonic) {
  console.error("MNEMONIC is required (off-chain/.env.local or environment)");
  process.exit(1);
}

const STALE_SUBJECTS = new Set(["bounty-ui-demo", "audit-contest-demo"]);
const MONTH_MS = 30 * 24 * 3_600_000;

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
  const now = Date.now();

  const live = (await contract.getEscrowUtxos())
    .map((utxo) => ({ utxo, datum: decodeEscrowDatum(utxo) }))
    .filter((r): r is { utxo: (typeof r)["utxo"]; datum: NonNullable<ReturnType<typeof decodeEscrowDatum>> } => r.datum !== undefined);

  // 1. Refund stale expired demo vaults (grant-expired-demo stays).
  for (const { utxo, datum } of live) {
    if (!STALE_SUBJECTS.has(datum.subjectId) || datum.deadline >= now) continue;
    const built = await contract.refundEscrow({ escrowUtxo: utxo, refundAddress: address });
    await built.sign();
    await built.submit();
    await confirmed(provider, built.txHash);
    console.log(`refunded ${datum.subjectId}:`, built.txHash);
  }

  // 2. Lock fresh 30-day vaults — skip any subject already live.
  const fresh: { subjectId: string; lovelace: bigint }[] = [
    { subjectId: "grant-m2-tranche", lovelace: 10_000_000n },
    { subjectId: "bounty-42-audit", lovelace: 5_000_000n },
  ];
  for (const f of fresh) {
    if (live.some((r) => r.datum.subjectId === f.subjectId && r.datum.deadline >= now)) {
      console.log(`skip ${f.subjectId}: live vault already on the rail`);
      continue;
    }
    const params: EscrowParams = {
      sponsor: { type: "key", hash: vkh },
      attestor: vkh,
      subjectId: f.subjectId,
      payouts: [
        { outcome: "approved", beneficiary: { type: "key", hash: vkh } },
        { outcome: "rejected", beneficiary: { type: "key", hash: vkh } },
      ],
      deadline: Date.now() + MONTH_MS,
    };
    const built = await contract.createEscrow(params, { lovelace: f.lovelace });
    await built.sign();
    await built.submit();
    await confirmed(provider, built.txHash);
    console.log(`locked ${f.subjectId}:  `, built.txHash);
  }

  console.log("\nrail refreshed — grant-m2-tranche awaits its verdict via the attestor wire.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
