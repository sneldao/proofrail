import { resolvePaymentKeyHash } from "@meshsdk/core";

import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import { createEscrowContractFromEnv, loadEnv, topupOnDevnet } from "./node.js";

// Runnable entry point for `just dev` / `npm start` and the `create` /
// `attest` / `settle` / `refund` commands. It submits real transactions when
// the blueprint is bundled and the required environment variables are present,
// and degrades to guidance otherwise. The blueprint is bundled from
// ../blueprint/plutus.json before this runs (the npm "pre" hooks call
// scripts/bundle-blueprint.mjs).
//
//   npm start                                        # status: blueprint + env readiness
//   npx tsx src/cli.ts create <subjectId> <deadlineMs> <lovelace> <attestorVkh> [outcome:beneficiaryVkh]...
//   npx tsx src/cli.ts attest <attestorAddress> <subjectId> <outcome>
//   npx tsx src/cli.ts settle <escrowTxHash> <attestationTxHash> <outcome> <payoutAddress>
//   npx tsx src/cli.ts refund <escrowTxHash> <refundAddress>

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { escrow } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  escrow (spend): ${escrow.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
    console.log("Run a transaction:");
    console.log(
      "  npx tsx src/cli.ts create <subjectId> <deadlineMs> <lovelace> <attestorVkh> [outcome:vkhHex]...",
    );
    console.log("  npx tsx src/cli.ts attest <attestorAddress> <subjectId> <outcome>");
    console.log(
      "  npx tsx src/cli.ts settle <escrowTxHash> <attestationTxHash> <outcome> <payoutAddress>",
    );
    console.log("  npx tsx src/cli.ts refund <escrowTxHash> <refundAddress>");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

function requireEnv() {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

/**
 * Find a specific escrow vault UTxO in a create transaction: the output at
 * the escrow script address carrying an inline datum.
 */
async function findEscrowUtxo(
  contract: Awaited<ReturnType<typeof createEscrowContractFromEnv>>["contract"],
  txHash: string,
  provider: Parameters<typeof topupOnDevnet>[0],
) {
  const utxos = await provider.fetchUTxOs(txHash);
  return utxos.find((u) => u.output.plutusData !== undefined);
}

/** Pull `--name=value` flags out of argv, returning { flags, rest }. */
function parseFlags(args: string[]): {
  flags: Map<string, string>;
  rest: string[];
} {
  const flags = new Map<string, string>();
  const rest: string[] = [];
  for (const arg of args) {
    const m = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (m) {
      flags.set(m[1]!, m[2]!);
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

async function create(
  subjectId: string,
  deadlineMs: string,
  lovelace: string,
  attestorVkh: string,
  payoutSpecs: string[],
  flags: Map<string, string>,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createEscrowContractFromEnv({ env });

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000"); // 10,000 ADA
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  if (payoutSpecs.length === 0) {
    throw new Error(
      "usage: create <subjectId> <deadlineMs> <lovelace> <attestorVkh> [outcome:beneficiaryVkhHex]...",
    );
  }
  if (!/^[0-9a-fA-F]{56}$/.test(attestorVkh)) {
    throw new Error("attestorVkh must be a 28-byte verification-key hash (56 hex chars)");
  }
  const payouts = payoutSpecs.map((spec) => {
    const idx = spec.indexOf(":");
    if (idx <= 0) throw new Error(`bad payout spec "${spec}" — want outcome:vkhHex`);
    return {
      outcome: spec.slice(0, idx),
      beneficiary: { type: "key" as const, hash: spec.slice(idx + 1) },
    };
  });

  const deadline = Number(deadlineMs);
  if (!Number.isFinite(deadline)) throw new Error("deadlineMs must be a number");

  // Optional on-chain settlement fee (v2): --fee-recipient=vkhHex --fee-bps=100
  const feeRecipient = flags.get("fee-recipient");
  const feeBps = flags.get("fee-bps");
  let fee;
  if (feeRecipient !== undefined || feeBps !== undefined) {
    if (
      feeRecipient === undefined ||
      !/^[0-9a-fA-F]{56}$/.test(feeRecipient)
    ) {
      throw new Error(
        "--fee-recipient must be a 28-byte key hash (56 hex chars)",
      );
    }
    const bps = Number(feeBps ?? "0");
    if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
      throw new Error("--fee-bps must be an integer in 0..10000");
    }
    fee = { recipient: { type: "key" as const, hash: feeRecipient }, bps };
  }

  // The sponsor is this wallet: refunds pay its payment credential.
  const sponsorHash = resolvePaymentKeyHash(address);
  const built = await contract.createEscrow(
    {
      sponsor: { type: "key", hash: sponsorHash },
      attestor: attestorVkh,
      subjectId,
      payouts,
      deadline,
      fee,
    },
    { lovelace: BigInt(lovelace) },
  );
  await built.sign();
  await built.submit();
  const { txHash } = built;

  console.log(`Escrow for "${subjectId}" created (deadline ${new Date(deadline).toISOString()}).`);
  console.log(`  tx: ${txHash}`);
}

async function attest(
  attestorAddress: string,
  subjectId: string,
  outcome: string,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createEscrowContractFromEnv({ env });

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "100");
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const built = await contract.issueAttestation({
    attestorAddress,
    subjectId,
    outcome,
  });
  await built.sign();
  await built.submit();

  console.log(`Attestation "${outcome}" for "${subjectId}" published at ${attestorAddress}.`);
  console.log(`  tx: ${built.txHash}`);
}

async function settle(
  escrowTxHash: string,
  attestationTxHash: string,
  outcome: string,
  payoutAddress: string,
  feeAddress?: string,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createEscrowContractFromEnv({ env });

  const [escrowUtxo, attestationUtxo] = await Promise.all([
    findEscrowUtxo(contract, escrowTxHash, provider),
    provider.fetchUTxOs(attestationTxHash).then((us) => us[0]),
  ]);
  if (!escrowUtxo) throw new Error(`no escrow UTxO found in tx ${escrowTxHash}`);
  if (!attestationUtxo) throw new Error(`no attestation UTxO found in tx ${attestationTxHash}`);

  const built = await contract.settleEscrow({
    escrowUtxo,
    attestationUtxo,
    outcome,
    payoutAddress,
    feeAddress,
  });
  // The payer signs by default; the attestor's key must co-sign for the
  // attestation input and the validator's is_authorized check.
  await built.sign();
  await built.submit();

  console.log(`Escrow settled with outcome "${outcome}".`);
  console.log(`  tx: ${built.txHash}`);
}

async function refund(escrowTxHash: string, refundAddress: string): Promise<void> {
  const env = requireEnv();
  const { contract, provider } = await createEscrowContractFromEnv({ env });

  const escrowUtxo = await findEscrowUtxo(contract, escrowTxHash, provider);
  if (!escrowUtxo) throw new Error(`no escrow UTxO found in tx ${escrowTxHash}`);

  const built = await contract.refundEscrow({ escrowUtxo, refundAddress });
  await built.sign();
  await built.submit();

  console.log("Escrow refunded to the sponsor.");
  console.log(`  tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      printStatus();
      break;
    case "create": {
      const { flags, rest } = parseFlags(args);
      if (rest.length < 4) {
        throw new Error(
          "usage: create <subjectId> <deadlineMs> <lovelace> <attestorVkh> [outcome:vkhHex]... [--fee-recipient=vkhHex --fee-bps=100]",
        );
      }
      await create(rest[0]!, rest[1]!, rest[2]!, rest[3]!, rest.slice(4), flags);
      break;
    }
    case "attest":
      if (args.length < 3) {
        throw new Error("usage: attest <attestorAddress> <subjectId> <outcome>");
      }
      await attest(args[0]!, args[1]!, args[2]!);
      break;
    case "settle": {
      const { flags, rest } = parseFlags(args);
      if (rest.length < 4) {
        throw new Error(
          "usage: settle <escrowTxHash> <attestationTxHash> <outcome> <payoutAddress> [--fee-address=addr...]",
        );
      }
      await settle(rest[0]!, rest[1]!, rest[2]!, rest[3]!, flags.get("fee-address"));
      break;
    }
    case "refund":
      if (args.length < 2) {
        throw new Error("usage: refund <escrowTxHash> <refundAddress>");
      }
      await refund(args[0]!, args[1]!);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | create | attest | settle | refund`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
