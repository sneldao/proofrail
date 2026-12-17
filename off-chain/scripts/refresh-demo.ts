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
  type UTxO,
} from "@meshsdk/core";

import {
  decodeEscrowDatum,
  EscrowContract,
  type EscrowParams,
  type FeeInput,
} from "../src/contract.js";

// Refreshes the live preprod rail on the v2 validator (on-chain settlement
// fee). Refunds any expired vaults we sponsored (except the canonical
// REFUND DUE consist), then seeds the v2 demo state:
//
//   * grant-m1-settled        100 ADA, 100 bps fee -> attested "approved"
//     and settled, paying a REAL 1 ADA fee to the fee-recipient account.
//   * bounty-expired-refunded   5 ADA, 100 bps fee, expired -> refunded in
//     full, proving 0% fee on refund.
//   * grant-m2-tranche        100 ADA, 100 bps fee, 30-day deadline — stays
//     AWAITING PROOF (the Weft rail emits its verdict).
//   * bounty-42-audit          50 ADA, 100 bps fee, 30-day deadline.
//   * grant-expired-demo       10 ADA, 100 bps fee, deadline 1h ago — the
//     canonical REFUND DUE consist.
//
// The fee recipient is the deterministic account-1 address of the same
// mnemonic (recoverable from off-chain/.env.local). Idempotent: a fresh
// vault is skipped if a non-expired vault with the same subject id is
// already live at the script address.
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

const KEEP_EXPIRED = new Set(["grant-expired-demo"]);
const MONTH_MS = 30 * 24 * 3_600_000;
const HOUR_MS = 3_600_000;
const FEE_BPS = 100;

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
  const enterprise = serializeAddressObj(pubKeyAddress(vkh), 0);

  // Distinct, recoverable fee-recipient account (account index 1).
  const feeWallet = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonic.split(/\s+/) },
    accountIndex: 1,
  });
  await feeWallet.init();
  const feeAddress = await feeWallet.getChangeAddress();
  const feeVkh = resolvePaymentKeyHash(feeAddress);
  const fee: FeeInput = { recipient: { type: "key", hash: feeVkh }, bps: FEE_BPS };
  console.log(`fee recipient: ${feeAddress} (vkh ${feeVkh})`);

  const contract = new EscrowContract({ provider, network: "preprod", wallet });
  const scriptAddress = contract.getEscrowAddress();
  const now = Date.now();

  const live = (await contract.getEscrowUtxos())
    .map((utxo) => ({ utxo, datum: decodeEscrowDatum(utxo) }))
    .filter(
      (r): r is { utxo: UTxO; datum: NonNullable<ReturnType<typeof decodeEscrowDatum>> } =>
        r.datum !== undefined,
    );

  const isLive = (subjectId: string) =>
    live.some((r) => r.datum.subjectId === subjectId && r.datum.deadline >= now);

  // 1. Refund expired vaults we sponsored (grant-expired-demo stays as the
  // canonical REFUND DUE consist).
  for (const { utxo, datum } of live) {
    if (datum.deadline >= now || KEEP_EXPIRED.has(datum.subjectId)) continue;
    if (datum.sponsor.type !== "key" || datum.sponsor.hash !== vkh) continue;
    const built = await contract.refundEscrow({ escrowUtxo: utxo, refundAddress: address });
    await built.sign();
    await built.submit();
    await confirmed(provider, built.txHash);
    console.log(`refunded ${datum.subjectId}:`, built.txHash);
  }

  const lock = async (
    subjectId: string,
    lovelace: bigint,
    deadline: number,
  ): Promise<string | undefined> => {
    if (isLive(subjectId)) {
      console.log(`skip ${subjectId}: live vault already on the rail`);
      return undefined;
    }
    const params: EscrowParams = {
      sponsor: { type: "key", hash: vkh },
      attestor: vkh,
      subjectId,
      payouts: [
        { outcome: "approved", beneficiary: { type: "key", hash: vkh } },
        { outcome: "rejected", beneficiary: { type: "key", hash: vkh } },
      ],
      deadline,
      fee,
    };
    const built = await contract.createEscrow(params, { lovelace });
    await built.sign();
    await built.submit();
    await confirmed(provider, built.txHash);
    console.log(`locked ${subjectId}:`, built.txHash);
    return built.txHash;
  };

  // 2. grant-m1-settled — real on-chain 1% fee settlement: 99 ADA to the
  // beneficiary, 1 ADA to the fee recipient.
  {
    const txHash = await lock("grant-m1-settled", 100_000_000n, now + MONTH_MS);
    if (txHash !== undefined) {
      const attest = await contract.issueAttestation({
        attestorAddress: enterprise,
        subjectId: "grant-m1-settled",
        outcome: "approved",
      });
      await attest.sign();
      await attest.submit();
      await confirmed(provider, attest.txHash);
      console.log("attested grant-m1-settled:", attest.txHash);

      const [escrowUtxo, attestationUtxo] = await Promise.all([
        provider
          .fetchUTxOs(txHash)
          .then((us) =>
            us.find((u) => u.output.address === scriptAddress && u.output.plutusData !== undefined),
          ),
        contract.findAttestationUtxo(enterprise, "grant-m1-settled", "approved"),
      ]);
      if (!escrowUtxo || !attestationUtxo) {
        throw new Error("could not locate escrow/attestation UTxO for grant-m1-settled");
      }
      const settled = await contract.settleEscrow({
        escrowUtxo,
        attestationUtxo,
        outcome: "approved",
        payoutAddress: enterprise,
        feeAddress,
      });
      await settled.sign();
      await settled.submit();
      await confirmed(provider, settled.txHash);
      console.log("settled grant-m1-settled (1% fee on-chain):", settled.txHash);
    }
  }

  // 3. bounty-expired-refunded — expired vault refunded in full: 0% fee.
  {
    const txHash = await lock("bounty-expired-refunded", 5_000_000n, now - 30_000);
    if (txHash !== undefined) {
      const escrowUtxo = await provider
        .fetchUTxOs(txHash)
        .then((us) =>
          us.find((u) => u.output.address === scriptAddress && u.output.plutusData !== undefined),
        );
      if (!escrowUtxo) throw new Error("could not locate bounty-expired-refunded vault");
      const refunded = await contract.refundEscrow({ escrowUtxo, refundAddress: address });
      await refunded.sign();
      await refunded.submit();
      await confirmed(provider, refunded.txHash);
      console.log("refunded bounty-expired-refunded (0% fee):", refunded.txHash);
    }
  }

  // 4. Active vaults.
  await lock("grant-m2-tranche", 100_000_000n, now + MONTH_MS);
  await lock("bounty-42-audit", 50_000_000n, now + MONTH_MS);
  await lock("grant-expired-demo", 10_000_000n, now - HOUR_MS);

  console.log("\nrail refreshed — grant-m2-tranche awaits its verdict via the attestor wire.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
