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

import { EscrowContract } from "../src/contract.js";

// Publishes an attestation for an already-seeded demo subject at the
// attestor's ENTERPRISE address — the address the frontend's public rail
// view scans (it cannot enumerate base addresses). Use after demo-seed.ts
// or to top up a live demo.
//
//   cd off-chain && npx tsx scripts/attest-enterprise.ts <subjectId> [outcome]
//   e.g. npx tsx scripts/attest-enterprise.ts bounty-ui-demo approved

const here = dirname(fileURLToPath(import.meta.url));
for (const path of [join(here, "../.env.local"), join(here, "../../.env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const mnemonic = (process.env.MNEMONIC ?? "").trim();
if (!mnemonic) {
  console.error("MNEMONIC is required (off-chain/.env.local or environment)");
  process.exit(1);
}

const [subjectId, outcome = "approved"] = process.argv.slice(2);
if (!subjectId) {
  console.error("usage: attest-enterprise.ts <subjectId> [outcome]");
  process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
  const enterprise = serializeAddressObj(pubKeyAddress(vkh), 0);

  const contract = new EscrowContract({ provider, network: "preprod", wallet });
  const built = await contract.issueAttestation({ attestorAddress: enterprise, subjectId, outcome });
  await built.sign();
  await built.submit();

  for (let i = 0; i < 60; i++) {
    try {
      await provider.fetchTxInfo(built.txHash);
      console.log(`attestation aboard: ${built.txHash}`);
      console.log(`at enterprise address: ${enterprise}`);
      return;
    } catch {
      await sleep(5000);
    }
  }
  throw new Error(`tx ${built.txHash} was not confirmed on preprod in time`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
