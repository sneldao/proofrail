import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildDirectory,
  buildLedgerMilestones,
  buildProgramSummary,
  parseKoiosHistoryTxs,
  type ClosedEscrow,
  type LiveEscrowLike,
} from "./program-data.ts";

const SCRIPT = "addr_test1wr4fxdnghvnn6eekrnc6w2gn5v46uqw3h5str4tt4jt75ksgmwjxr";

const hex = (s: string) =>
  Array.from(new TextEncoder().encode(s)).map((b) => b.toString(16).padStart(2, "0")).join("");

const keyCred = (hash: string) => ({ constructor: 0, fields: [{ bytes: hash }] });
const scriptCred = (hash: string) => ({ constructor: 1, fields: [{ bytes: hash }] });

const escrowDatum = (subject: string, deadline: number, fee?: { hash: string; bps: number }) => ({
  constructor: 0,
  fields: [
    keyCred("aaaa1111"),
    { bytes: "bbbb2222" }, // attestor vkh
    { bytes: hex(subject) },
    {
      list: [
        { constructor: 0, fields: [{ bytes: hex("approved") }, keyCred("cccc3333")] },
        { constructor: 0, fields: [{ bytes: hex("rejected") }, keyCred("aaaa1111")] },
      ],
    },
    { int: deadline },
    // v2 sixth field — Option<FeeConfig>; omitted entirely for legacy v1 datums
    ...(fee === undefined
      ? []
      : [
          {
            constructor: 0,
            fields: [
              { constructor: 0, fields: [keyCred(fee.hash), { int: fee.bps }] },
            ],
          },
        ]),
  ],
});

const attestationDatum = (subject: string, outcome: string) => ({
  constructor: 0,
  fields: [{ bytes: hex(subject) }, { bytes: hex(outcome) }, { int: 1 }],
});

const lockInput = (subject: string, value: string, deadline: number, fee?: { hash: string; bps: number }) => ({
  payment_addr: { bech32: SCRIPT },
  tx_hash: "lockhash" + subject,
  tx_index: 0,
  value,
  inline_datum: { value: escrowDatum(subject, deadline, fee) },
});

const settledTx = (subject: string, outcome: string, ts: number, value = "5000000", fee?: { hash: string; bps: number }) => ({
  tx_hash: "settle-" + subject,
  tx_timestamp: ts,
  inputs: [
    { payment_addr: { bech32: "addr_test1wallet" }, tx_hash: "fee", tx_index: 1, value: "2000000" },
    {
      payment_addr: { bech32: "addr_test1attestor" },
      tx_hash: "att-" + subject,
      tx_index: 0,
      value: "1500000",
      inline_datum: { value: attestationDatum(subject, outcome) },
    },
    lockInput(subject, value, ts - 3600, fee),
  ],
  plutus_contracts: [
    { input: { redeemer: { datum: { value: { constructor: 0, fields: [{ bytes: hex(outcome) }] } } } } },
  ],
});

const refundedTx = (subject: string, ts: number, value = "3000000") => ({
  tx_hash: "refund-" + subject,
  tx_timestamp: ts,
  inputs: [
    { payment_addr: { bech32: "addr_test1wallet" }, tx_hash: "fee2", tx_index: 0, value: "2000000" },
    lockInput(subject, value, ts - 7200),
  ],
  plutus_contracts: [
    { input: { redeemer: { datum: { value: { constructor: 1, fields: [] } } } } },
  ],
});

test("parseKoiosHistoryTxs: settled tx decodes datum, outcome, status", () => {
  const rows = parseKoiosHistoryTxs([settledTx("bounty-42", "approved", 1_700_000_000)], SCRIPT);
  assert.equal(rows.length, 1);
  const r = rows[0]!;
  assert.equal(r.status, "settled");
  assert.equal(r.outcome, "approved");
  assert.equal(r.datum.subjectId, "bounty-42");
  assert.equal(r.datum.attestor, "bbbb2222");
  assert.deepEqual(r.datum.sponsor, { type: "key", hash: "aaaa1111" });
  assert.equal(r.datum.payouts.length, 2);
  assert.equal(r.lovelace, 5_000_000n);
  assert.equal(r.txHash, "settle-bounty-42");
  assert.equal(r.lockTxHash, "lockhashbounty-42");
  assert.equal(r.settledAt, 1_700_000_000_000);
});

test("parseKoiosHistoryTxs: refund tx (redeemer 1, no attestation) is refunded", () => {
  const rows = parseKoiosHistoryTxs([refundedTx("grant-m1", 1_700_000_000)], SCRIPT);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.status, "refunded");
  assert.equal(rows[0]!.outcome, undefined);
});

test("parseKoiosHistoryTxs: lock-only tx (no script input spent) is skipped; sorted desc", () => {
  const lockOnly = {
    tx_hash: "lockonly",
    tx_timestamp: 1_699_000_000,
    inputs: [{ payment_addr: { bech32: "addr_test1wallet" }, tx_hash: "x", tx_index: 0, value: "9000000" }],
    plutus_contracts: [],
  };
  const rows = parseKoiosHistoryTxs(
    [refundedTx("a", 1_700_000_000), lockOnly, settledTx("b", "rejected", 1_700_000_100)],
    SCRIPT,
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.txHash, "settle-b");
  assert.equal(rows[1]!.txHash, "refund-a");
});

const liveRow = (subject: string, lovelace: string, deadline: number, proofs: string[] = []): LiveEscrowLike => ({
  utxo: {
    input: { txHash: "live-" + subject, outputIndex: 0 },
    output: { amount: [{ unit: "lovelace", quantity: lovelace }] },
  },
  datum: {
    sponsor: { type: "key", hash: "aaaa1111" },
    attestor: "bbbb2222",
    subjectId: subject,
    payouts: [
      { outcome: "approved", beneficiary: { type: "key", hash: "cccc3333" } },
      { outcome: "rejected", beneficiary: { type: "key", hash: "aaaa1111" } },
    ],
    deadline,
  },
  lockedAt: deadline - 86400_000,
  proofs: new Set(proofs),
});

const closed = (subject: string, status: "settled" | "refunded", lovelace: bigint, outcome?: string): ClosedEscrow => ({
  txHash: "closed-" + subject,
  lockTxHash: "lockhash" + subject,
  lockOutputIndex: 0,
  datum: {
    sponsor: { type: "key", hash: "aaaa1111" },
    attestor: "bbbb2222",
    subjectId: subject,
    payouts: [
      { outcome: "approved", beneficiary: { type: "key", hash: "cccc3333" } },
      { outcome: "rejected", beneficiary: { type: "key", hash: "aaaa1111" } },
    ],
    deadline: 1_600_000_000_000,
  },
  lovelace,
  status,
  outcome,
  settledAt: 1_699_999_000_000,
});

const NOW = 1_700_000_000_000;

test("parseKoiosHistoryTxs: v2 6-field datum decodes the settlement fee", () => {
  const rows = parseKoiosHistoryTxs(
    [settledTx("grant-m1", "approved", 1_700_000_000, "100000000", { hash: "fee99999", bps: 100 })],
    SCRIPT,
  );
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.datum.fee, {
    recipient: { type: "key", hash: "fee99999" },
    bps: 100,
  });
});

test("buildProgramSummary: enforced + potential on-chain fees", () => {
  const fee = { recipient: { type: "key" as const, hash: "fee99999" }, bps: 100 };
  const settledWithFee = {
    ...closed("s", "settled", 100_000_000n, "approved"),
    datum: { ...closed("s", "settled", 100_000_000n, "approved").datum, fee },
  };
  const liveWithFee = {
    ...liveRow("p", "50000000", NOW + 100_000, ["approved"]),
    datum: { ...liveRow("p", "50000000", NOW + 100_000, ["approved"]).datum, fee },
  };
  const ms = buildLedgerMilestones(
    [liveWithFee, liveRow("x", "30000000", NOW - 1000)],
    [settledWithFee],
    NOW,
  );
  const s = buildProgramSummary(ms);
  // 1% of 100 ADA settled, enforced on-chain
  assert.equal(s.enforcedFeesLovelace, 1_000_000n);
  // 1% of 50 ADA still locked (expired vault never earns a fee)
  assert.equal(s.lockedFeePotentialLovelace, 500_000n);
});

test("computeFeeLovelace: bps of lovelace, zero-safe", async () => {
  const { computeFeeLovelace } = await import("./program-data.ts");
  assert.equal(computeFeeLovelace(100_000_000n, { bps: 100 }), 1_000_000n);
  assert.equal(computeFeeLovelace(100_000_000n, { bps: 10_000 }), 100_000_000n);
  assert.equal(computeFeeLovelace(100_000_000n, { bps: 0 }), 0n);
  assert.equal(computeFeeLovelace(100_000_000n, undefined), 0n);
  assert.equal(computeFeeLovelace(999_999n, { bps: 100 }), 9_999n);
});

test("buildLedgerMilestones: unifies live + closed, correct statuses & labels", () => {
  const ms = buildLedgerMilestones(
    [
      liveRow("p", "10000000", NOW + 100_000, ["approved"]),
      liveRow("o", "20000000", NOW + 100_000),
      liveRow("x", "30000000", NOW - 1000),
    ],
    [closed("s", "settled", 5_000_000n, "approved"), closed("r", "refunded", 3_000_000n)],
    NOW,
  );
  assert.equal(ms.length, 5);
  const bySubject = new Map(ms.map((m) => [m.subjectId, m]));
  assert.equal(bySubject.get("p")!.status, "proof");
  assert.equal(bySubject.get("p")!.statusLabel, "PROOF ABOARD");
  assert.equal(bySubject.get("p")!.outcome, "approved");
  assert.equal(bySubject.get("p")!.liveIndex, 0);
  assert.equal(bySubject.get("o")!.status, "open");
  assert.equal(bySubject.get("o")!.statusLabel, "AWAITING PROOF");
  assert.equal(bySubject.get("x")!.status, "expired");
  assert.equal(bySubject.get("x")!.statusLabel, "REFUND DUE");
  assert.equal(bySubject.get("s")!.statusLabel, "SETTLED");
  assert.equal(bySubject.get("r")!.statusLabel, "REFUNDED");
  // sorted desc by timestamp: closed rows (settledAt ~now) before live (lockedAt ~now-24h)
  assert.equal(ms[0]!.subjectId, "s");
  assert.equal(ms[1]!.subjectId, "r");
});

test("buildProgramSummary: capital totals, 1% fee, counts", () => {
  const ms = buildLedgerMilestones(
    [
      liveRow("p", "10000000", NOW + 100_000, ["approved"]),
      liveRow("o", "20000000", NOW + 100_000),
      liveRow("x", "30000000", NOW - 1000),
    ],
    [closed("s", "settled", 5_000_000n, "approved"), closed("r", "refunded", 3_000_000n)],
    NOW,
  );
  const s = buildProgramSummary(ms);
  assert.equal(s.totalCommittedLovelace, 68_000_000n);
  assert.equal(s.releasedLovelace, 5_000_000n);
  assert.equal(s.lockedLovelace, 30_000_000n);
  assert.equal(s.refundDueLovelace, 30_000_000n);
  assert.equal(s.refundedLovelace, 3_000_000n);
  assert.equal(s.conventionFeeLovelace, 50_000n);
  assert.equal(s.totalCount, 5);
  assert.equal(s.liveCount, 3);
  assert.equal(s.proofAboardCount, 1);
  assert.equal(s.awaitingCount, 1);
  assert.equal(s.refundDueCount, 1);
  assert.equal(s.settledCount, 1);
  assert.equal(s.refundedCount, 1);
});

test("buildDirectory: beneficiary economics + attestor accountability", () => {
  const ms = buildLedgerMilestones(
    [
      liveRow("p", "10000000", NOW + 100_000, ["approved"]),
      liveRow("x", "30000000", NOW - 1000),
    ],
    [closed("s", "settled", 5_000_000n, "approved"), closed("r", "refunded", 3_000_000n)],
    NOW,
  );
  const { beneficiaries, attestors } = buildDirectory(ms);

  // all payouts' first beneficiary is cccc3333
  const ben = beneficiaries.find((b) => b.credential === "cccc3333");
  assert.ok(ben);
  assert.equal(ben.milestones.length, 4);
  assert.equal(ben.credentialType, "key");
  assert.equal(ben.earnedLovelace, 5_000_000n);
  // expired vaults can only refund to the sponsor — not pending earnings
  assert.equal(ben.pendingLovelace, 10_000_000n);
  assert.equal(ben.settledCount, 1);
  assert.equal(ben.liveCount, 2);
  assert.equal(ben.refundedCount, 1);
  assert.equal(ben.completionRate, 50);

  const att = attestors.find((a) => a.vkh === "bbbb2222");
  assert.ok(att);
  assert.equal(att.assignedCount, 4);
  assert.equal(att.settledCount, 1);
  assert.equal(att.proofAboardCount, 1);
  assert.equal(att.refundDueCount, 1);
  assert.equal(att.refundedCount, 1);
  assert.equal(att.awaitingCount, 0);
  assert.equal(att.totalVolumeLovelace, 48_000_000n);
});
