import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { config as loadDotenv } from "dotenv";
import {
  deserializeAddress,
  KoiosProvider,
  MeshWallet,
  output,
  TxBuilder,
} from "@meshsdk/core";

import { getBundledValidators, LANGUAGE_VERSION } from "../src/contract.js";

// Publishes the ProofRail `escrow` spending validator to Cardano preprod as a
// reference script: an output at the deployer wallet carrying the compiled
// script, so the script lives on-chain at a known UTxO and its address/hash
// can be quoted in the README. Koios is used because it needs no API key.
//
//   MNEMONIC="..." npx tsx scripts/deploy-preprod.ts
//
// MNEMONIC comes from ../.env.local (gitignored) or the environment.

const here = dirname(fileURLToPath(import.meta.url));
for (const path of [join(here, "../.env.local"), join(here, "../../.env.local")]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const mnemonic = (process.env.MNEMONIC ?? "").trim();
if (!mnemonic) {
  console.error("MNEMONIC is required (off-chain/.env.local or environment)");
  process.exit(1);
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
  const changeAddress = await wallet.getChangeAddress();

  const escrow = getBundledValidators().escrow;
  const builder = new TxBuilder({ network: "preprod", provider });

  const scriptAddress = builder.scriptAddress({
    code: escrow,
    version: LANGUAGE_VERSION,
  });
  const scriptHash = (() => {
    try {
      const d = deserializeAddress(scriptAddress);
      return typeof d.scriptHash === "string" ? d.scriptHash : "";
    } catch {
      return "";
    }
  })();

  console.log("escrow script address:", scriptAddress);
  console.log("escrow script hash:  ", scriptHash);
  console.log("deployer address:    ", changeAddress);

  const built = await builder.build(
    [
      output({
        address: changeAddress,
        value: { lovelace: 10_000_000n },
        scriptRef: { version: LANGUAGE_VERSION, code: escrow },
        label: "script-ref",
      }),
    ],
    { payer: wallet },
  );
  await built.sign();
  await built.submit();
  console.log("deployment tx:", built.txHash);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
