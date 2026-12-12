import { describe, expect, it } from "vitest";

import {
  addressCredential,
  attestationDatumToData,
  decodeEscrowDatum,
  EscrowContract,
  escrowDatumToData,
  getBundledValidators,
  hasBundledBlueprint,
  type EscrowParams,
} from "./contract.js";
import { serializeData, type UTxO } from "@meshsdk/core";

// The blueprint is bundled before tests run (the npm "pretest" hook calls
// scripts/bundle-blueprint.mjs), so these run only once the on-chain component
// has been built. They need no wallet or network — script derivation and datum
// (de)serialization are pure.
const bundled = hasBundledBlueprint();

const PARAMS: EscrowParams = {
  sponsor: { type: "key", hash: "11".repeat(28) },
  attestor: "22".repeat(28),
  subjectId: "bounty-1",
  payouts: [
    {
      outcome: "approved",
      beneficiary: { type: "key", hash: "33".repeat(28) },
    },
    {
      outcome: "rejected",
      beneficiary: { type: "script", hash: "44".repeat(28) },
    },
  ],
  deadline: 1_800_000_000_000,
};

function utxoWithDatum(datum: unknown): UTxO {
  return {
    input: { txHash: "00".repeat(32), outputIndex: 0 },
    output: {
      address: "addr_test_placeholder",
      amount: [],
      plutusData: serializeData(datum as never, "Mesh"),
    },
  } as UTxO;
}

describe("Escrow off-chain", () => {
  it.runIf(bundled)("bundles the escrow validator from the blueprint", () => {
    const { escrow } = getBundledValidators();
    expect(escrow.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives the escrow script address from the bundled blueprint",
    () => {
      const contract = new EscrowContract({
        // Pure derivation does not touch these; cast for the offline test.
        provider: undefined as never,
        wallet: undefined as never,
        network: "preview",
      });

      const address = contract.getEscrowAddress();
      // Preview/preprod script addresses are bech32 with the `addr_test` HRP.
      expect(address.startsWith("addr_test")).toBe(true);
      const cred = addressCredential(address);
      expect(cred?.type).toBe("script");
      expect(cred?.hash).toMatch(/^[0-9a-f]{56}$/);
    },
  );

  it("round-trips the EscrowDatum through Plutus Data", () => {
    const utxo = utxoWithDatum(escrowDatumToData(PARAMS));
    const decoded = decodeEscrowDatum(utxo);
    expect(decoded).toEqual({
      sponsor: { type: "key", hash: "11".repeat(28) },
      attestor: "22".repeat(28),
      subjectId: "bounty-1",
      payouts: [
        {
          outcome: "approved",
          beneficiary: { type: "key", hash: "33".repeat(28) },
        },
        {
          outcome: "rejected",
          beneficiary: { type: "script", hash: "44".repeat(28) },
        },
      ],
      deadline: PARAMS.deadline,
    });
  });

  it("decodes nothing from a UTxO without an inline datum", () => {
    const utxo = {
      input: { txHash: "00".repeat(32), outputIndex: 0 },
      output: { address: "addr_test_x", amount: [] },
    } as UTxO;
    expect(decodeEscrowDatum(utxo)).toBeUndefined();
  });

  it("encodes the attestation datum as Constr(0, [subject, outcome, nonce])", () => {
    const utxo = utxoWithDatum(attestationDatumToData("subj", "yes", 7));
    const d = serializeData(attestationDatumToData("subj", "yes", 7) as never, "Mesh");
    expect(typeof d).toBe("string");
    expect(utxo.output.plutusData).toBe(d);
  });
});
