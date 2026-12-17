// Program data layer — pure TypeScript, no chain-provider imports.
// Turns raw Koios history txs into closed-escrow records, and unifies live
// vaults + closed escrows into one ledger with program-level aggregates
// (capital committed/released/locked/refunded) and participant directories
// (beneficiaries, attestors). Kept provider-free so it unit-tests under
// `node --test` directly.

export type Credential = { type: "key" | "script"; hash: string };

export type EscrowDatumShape = {
  sponsor: Credential;
  attestor: string;
  subjectId: string;
  payouts: { outcome: string; beneficiary: Credential }[];
  deadline: number;
  /** v2 on-chain settlement fee (`Option<FeeConfig>`); absent on v1 datums. */
  fee?: { recipient: Credential; bps: number };
};

export type EscrowHistoryStatus = "settled" | "refunded";

export type ClosedEscrow = {
  txHash: string;
  lockTxHash: string;
  lockOutputIndex: number;
  datum: EscrowDatumShape;
  lovelace: bigint;
  status: EscrowHistoryStatus;
  outcome?: string;
  settledAt: number;
};

// --- live row shape (structural — matches PublicEscrow & { proofs }) --------

export type LiveEscrowLike = {
  utxo: {
    input: { txHash: string; outputIndex: number };
    output: { amount: { unit: string; quantity: string }[] };
  };
  datum: EscrowDatumShape;
  lockedAt: number;
  proofs: Set<string>;
};

// --- unified ledger ---------------------------------------------------------

export type LedgerStatus = "proof" | "open" | "expired" | "settled" | "refunded";

export type LedgerMilestone = {
  key: string;
  subjectId: string;
  status: LedgerStatus;
  statusLabel: "PROOF ABOARD" | "AWAITING PROOF" | "REFUND DUE" | "SETTLED" | "REFUNDED";
  lovelace: bigint;
  txHash: string;
  lockTxHash: string;
  lockOutputIndex: number;
  sponsor: Credential;
  attestor: string;
  payouts: { outcome: string; beneficiary: Credential }[];
  deadline: number;
  timestamp: number;
  outcome?: string;
  liveIndex?: number;
  fee?: { recipient: Credential; bps: number };
};

export type ProgramSummary = {
  totalCommittedLovelace: bigint;
  releasedLovelace: bigint;
  lockedLovelace: bigint;
  refundDueLovelace: bigint;
  refundedLovelace: bigint;
  conventionFeeLovelace: bigint;
  /** Fees actually enforced on-chain by settled fee-bearing vaults. */
  enforcedFeesLovelace: bigint;
  /** Expected on-chain fees on active/proof-aboard fee-bearing vaults. */
  lockedFeePotentialLovelace: bigint;
  totalCount: number;
  liveCount: number;
  proofAboardCount: number;
  awaitingCount: number;
  refundDueCount: number;
  settledCount: number;
  refundedCount: number;
};

export type BeneficiaryRecord = {
  credential: string;
  credentialType: "key" | "script";
  milestones: LedgerMilestone[];
  earnedLovelace: bigint;
  pendingLovelace: bigint;
  settledCount: number;
  liveCount: number;
  refundedCount: number;
  completionRate: number | null;
};

export type AttestorRecord = {
  vkh: string;
  assignedCount: number;
  settledCount: number;
  proofAboardCount: number;
  awaitingCount: number;
  refundDueCount: number;
  refundedCount: number;
  totalVolumeLovelace: bigint;
  milestones: LedgerMilestone[];
};

export type ProgramDirectory = {
  beneficiaries: BeneficiaryRecord[];
  attestors: AttestorRecord[];
};

// --- Koios /tx_info parsing --------------------------------------------------

type AnyRecord = Record<string, unknown>;

const isRec = (v: unknown): v is AnyRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const utf8 = (hex: string): string => {
  try {
    return new TextDecoder().decode(
      Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16))),
    );
  } catch {
    return "";
  }
};

const credential = (v: unknown): Credential | undefined => {
  if (!isRec(v)) return undefined;
  const c = v["constructor"];
  const fields = Array.isArray(v.fields) ? v.fields : [];
  const inner = fields[0];
  if (!isRec(inner) || typeof inner.bytes !== "string") return undefined;
  if (c === 0) return { type: "key", hash: inner.bytes };
  if (c === 1) return { type: "script", hash: inner.bytes };
  return undefined;
};

const escrowDatum = (v: unknown): EscrowDatumShape | undefined => {
  if (!isRec(v) || v["constructor"] !== 0) return undefined;
  const f = Array.isArray(v.fields) ? v.fields : [];
  if (f.length !== 5 && f.length !== 6) return undefined;
  const sponsor = credential(f[0]);
  if (!sponsor || !isRec(f[1]) || typeof f[1].bytes !== "string") return undefined;
  if (!isRec(f[2]) || typeof f[2].bytes !== "string") return undefined;
  if (!isRec(f[3]) || !Array.isArray(f[3].list)) return undefined;
  if (!isRec(f[4]) || typeof f[4].int !== "number") return undefined;

  const payouts: EscrowDatumShape["payouts"] = [];
  for (const p of f[3].list) {
    if (!isRec(p) || p["constructor"] !== 0) continue;
    const pf = Array.isArray(p.fields) ? p.fields : [];
    if (pf.length < 2 || !isRec(pf[0]) || typeof pf[0].bytes !== "string") continue;
    const beneficiary = credential(pf[1]);
    if (!beneficiary) continue;
    payouts.push({ outcome: utf8(pf[0].bytes), beneficiary });
  }

  // v2 field 6: Option<FeeConfig> — Constr(0, [Constr(0, [cred, bps])])
  // for Some, Constr(1, []) for None; absent entirely on v1 datums.
  let fee: EscrowDatumShape["fee"];
  if (f.length === 6) {
    const opt = f[5];
    if (!isRec(opt)) return undefined;
    if (opt["constructor"] === 0) {
      const inner = Array.isArray(opt.fields) ? opt.fields[0] : undefined;
      if (!isRec(inner) || !Array.isArray(inner.fields) || inner.fields.length !== 2) {
        return undefined;
      }
      const recipient = credential(inner.fields[0]);
      const bps = inner.fields[1];
      if (!recipient || !isRec(bps) || typeof bps.int !== "number") return undefined;
      fee = { recipient, bps: bps.int };
    } else if (opt["constructor"] !== 1) {
      return undefined;
    }
  }

  return {
    sponsor,
    attestor: f[1].bytes,
    subjectId: utf8(f[2].bytes),
    payouts,
    deadline: f[4].int,
    fee,
  };
};

/** The on-chain settlement fee a vault charges: lovelace * bps / 10_000. */
export function computeFeeLovelace(
  lovelace: bigint,
  fee?: { bps: number },
): bigint {
  if (!fee || fee.bps <= 0) return 0n;
  return (lovelace * BigInt(fee.bps)) / 10_000n;
}

// AttestationDatum: constructor 0, [bytes(subject), bytes(outcome), int nonce]
const attestationDatum = (v: unknown): { subjectId: string; outcome: string } | undefined => {
  if (!isRec(v) || v["constructor"] !== 0) return undefined;
  const f = Array.isArray(v.fields) ? v.fields : [];
  if (f.length !== 3) return undefined;
  if (!isRec(f[0]) || typeof f[0].bytes !== "string") return undefined;
  if (!isRec(f[1]) || typeof f[1].bytes !== "string") return undefined;
  return { subjectId: utf8(f[0].bytes), outcome: utf8(f[1].bytes) };
};

const inputAddress = (input: unknown): string | undefined => {
  if (!isRec(input)) return undefined;
  const addr = input.payment_addr;
  if (isRec(addr) && typeof addr.bech32 === "string") return addr.bech32;
  return undefined;
};

const inputDatum = (input: unknown): unknown => {
  if (!isRec(input)) return undefined;
  const d = input.inline_datum;
  return isRec(d) ? d.value : undefined;
};

// A spend tx (settle or refund) always spends the escrow UTxO at the script
// address — that input carries the EscrowDatum. Settle vs refund: a consumed
// AttestationDatum naming the same subject_id marks a settle, and so does a
// spend redeemer of constructor 0; redeemer constructor 1 is a refund.
export function parseKoiosHistoryTxs(txs: unknown[], scriptAddress: string): ClosedEscrow[] {
  const closed: ClosedEscrow[] = [];
  for (const tx of txs) {
    if (!isRec(tx)) continue;
    const inputs = Array.isArray(tx.inputs) ? tx.inputs : [];

    let escrowInput: AnyRecord | undefined;
    let datum: EscrowDatumShape | undefined;
    for (const input of inputs) {
      if (inputAddress(input) !== scriptAddress) continue;
      const d = escrowDatum(inputDatum(input));
      if (d) {
        escrowInput = input as AnyRecord;
        datum = d;
        break;
      }
    }
    if (!escrowInput || !datum) continue;

    let outcome: string | undefined;
    let attestationSeen = false;
    for (const input of inputs) {
      if (input === escrowInput) continue;
      const a = attestationDatum(inputDatum(input));
      if (a && a.subjectId === datum.subjectId) {
        attestationSeen = true;
        outcome = a.outcome;
        break;
      }
    }

    let redeemerIsSettle = false;
    const contracts = Array.isArray(tx.plutus_contracts) ? tx.plutus_contracts : [];
    for (const c of contracts) {
      const r = isRec(c) ? c.input : undefined;
      const value = isRec(r) && isRec(r.redeemer) && isRec(r.redeemer.datum)
        ? r.redeemer.datum.value
        : undefined;
      if (isRec(value) && value["constructor"] === 0) redeemerIsSettle = true;
    }

    const status: EscrowHistoryStatus =
      attestationSeen || redeemerIsSettle ? "settled" : "refunded";

    closed.push({
      txHash: typeof tx.tx_hash === "string" ? tx.tx_hash : "",
      lockTxHash: typeof escrowInput.tx_hash === "string" ? escrowInput.tx_hash : "",
      lockOutputIndex:
        typeof escrowInput.tx_index === "number" ? escrowInput.tx_index : 0,
      datum,
      lovelace: BigInt(
        typeof escrowInput.value === "string" ? escrowInput.value : "0",
      ),
      status,
      outcome,
      settledAt:
        typeof tx.tx_timestamp === "number" ? tx.tx_timestamp * 1000 : 0,
    });
  }
  return closed.sort((a, b) => b.settledAt - a.settledAt);
}

// --- unified ledger builders -------------------------------------------------

const liveLovelace = (row: LiveEscrowLike): bigint => {
  const v = row.utxo.output.amount.find((a) => a.unit === "lovelace");
  return v ? BigInt(v.quantity) : 0n;
};

export function buildLedgerMilestones(
  liveRows: LiveEscrowLike[],
  closedRows: ClosedEscrow[],
  now: number,
): LedgerMilestone[] {
  const milestones: LedgerMilestone[] = [];

  liveRows.forEach((row, i) => {
    const expired = row.datum.deadline <= now;
    const status: LedgerStatus = expired ? "expired" : row.proofs.size > 0 ? "proof" : "open";
    const proven = [...row.proofs][0];
    milestones.push({
      key: `live:${row.utxo.input.txHash}#${row.utxo.input.outputIndex}`,
      subjectId: row.datum.subjectId,
      status,
      statusLabel: expired ? "REFUND DUE" : row.proofs.size > 0 ? "PROOF ABOARD" : "AWAITING PROOF",
      lovelace: liveLovelace(row),
      txHash: row.utxo.input.txHash,
      lockTxHash: row.utxo.input.txHash,
      lockOutputIndex: row.utxo.input.outputIndex,
      sponsor: row.datum.sponsor,
      attestor: row.datum.attestor,
      payouts: row.datum.payouts,
      deadline: row.datum.deadline,
      timestamp: row.lockedAt,
      outcome: proven,
      liveIndex: i,
      fee: row.datum.fee,
    });
  });

  for (const c of closedRows) {
    milestones.push({
      key: `closed:${c.txHash}`,
      subjectId: c.datum.subjectId,
      status: c.status,
      statusLabel: c.status === "settled" ? "SETTLED" : "REFUNDED",
      lovelace: c.lovelace,
      txHash: c.txHash,
      lockTxHash: c.lockTxHash,
      lockOutputIndex: c.lockOutputIndex,
      sponsor: c.datum.sponsor,
      attestor: c.datum.attestor,
      payouts: c.datum.payouts,
      deadline: c.datum.deadline,
      timestamp: c.settledAt,
      outcome: c.outcome,
      fee: c.datum.fee,
    });
  }

  return milestones.sort((a, b) => b.timestamp - a.timestamp);
}

export function buildProgramSummary(milestones: LedgerMilestone[]): ProgramSummary {
  const s: ProgramSummary = {
    totalCommittedLovelace: 0n,
    releasedLovelace: 0n,
    lockedLovelace: 0n,
    refundDueLovelace: 0n,
    refundedLovelace: 0n,
    conventionFeeLovelace: 0n,
    enforcedFeesLovelace: 0n,
    lockedFeePotentialLovelace: 0n,
    totalCount: milestones.length,
    liveCount: 0,
    proofAboardCount: 0,
    awaitingCount: 0,
    refundDueCount: 0,
    settledCount: 0,
    refundedCount: 0,
  };
  for (const m of milestones) {
    s.totalCommittedLovelace += m.lovelace;
    switch (m.status) {
      case "settled":
        s.releasedLovelace += m.lovelace;
        s.settledCount += 1;
        s.enforcedFeesLovelace += computeFeeLovelace(m.lovelace, m.fee);
        break;
      case "refunded":
        s.refundedLovelace += m.lovelace;
        s.refundedCount += 1;
        break;
      case "expired":
        s.refundDueLovelace += m.lovelace;
        s.refundDueCount += 1;
        s.liveCount += 1;
        break;
      case "proof":
        s.lockedLovelace += m.lovelace;
        s.proofAboardCount += 1;
        s.liveCount += 1;
        s.lockedFeePotentialLovelace += computeFeeLovelace(m.lovelace, m.fee);
        break;
      case "open":
        s.lockedLovelace += m.lovelace;
        s.awaitingCount += 1;
        s.liveCount += 1;
        s.lockedFeePotentialLovelace += computeFeeLovelace(m.lovelace, m.fee);
        break;
    }
  }
  s.conventionFeeLovelace = s.releasedLovelace / 100n;
  return s;
}

// The beneficiary a milestone resolves to: the matched outcome's beneficiary
// for settled rows, else the first ("approved") payout beneficiary.
const primaryBeneficiary = (m: LedgerMilestone): Credential | undefined => {
  if (m.status === "settled" && m.outcome) {
    const p = m.payouts.find((p) => p.outcome === m.outcome);
    if (p) return p.beneficiary;
  }
  return m.payouts[0]?.beneficiary;
};

export function buildDirectory(milestones: LedgerMilestone[]): ProgramDirectory {
  const benMap = new Map<string, BeneficiaryRecord>();
  const attMap = new Map<string, AttestorRecord>();

  for (const m of milestones) {
    const ben = primaryBeneficiary(m);
    if (ben) {
      const key = ben.hash;
      let rec = benMap.get(key);
      if (!rec) {
        rec = {
          credential: key,
          credentialType: ben.type,
          milestones: [],
          earnedLovelace: 0n,
          pendingLovelace: 0n,
          settledCount: 0,
          liveCount: 0,
          refundedCount: 0,
          completionRate: null,
        };
        benMap.set(key, rec);
      }
      rec.milestones.push(m);
      if (m.status === "settled") {
        rec.settledCount += 1;
        rec.earnedLovelace += m.lovelace;
      } else if (m.status === "refunded") {
        rec.refundedCount += 1;
      } else {
        rec.liveCount += 1;
        // only vaults the beneficiary can still earn count as pending —
        // an expired vault can only refund to the sponsor
        if (m.status === "proof" || m.status === "open") {
          rec.pendingLovelace += m.lovelace;
        }
      }
    }

    let att = attMap.get(m.attestor);
    if (!att) {
      att = {
        vkh: m.attestor,
        assignedCount: 0,
        settledCount: 0,
        proofAboardCount: 0,
        awaitingCount: 0,
        refundDueCount: 0,
        refundedCount: 0,
        totalVolumeLovelace: 0n,
        milestones: [],
      };
      attMap.set(m.attestor, att);
    }
    att.assignedCount += 1;
    att.totalVolumeLovelace += m.lovelace;
    att.milestones.push(m);
    switch (m.status) {
      case "settled": att.settledCount += 1; break;
      case "refunded": att.refundedCount += 1; break;
      case "expired": att.refundDueCount += 1; break;
      case "proof": att.proofAboardCount += 1; break;
      case "open": att.awaitingCount += 1; break;
    }
  }

  for (const rec of benMap.values()) {
    const done = rec.settledCount + rec.refundedCount;
    rec.completionRate = done === 0 ? null : Math.round((rec.settledCount / done) * 100);
  }

  const byVolume = (a: AttestorRecord, b: AttestorRecord) =>
    b.totalVolumeLovelace > a.totalVolumeLovelace ? 1 : b.totalVolumeLovelace < a.totalVolumeLovelace ? -1 : 0;

  return {
    beneficiaries: [...benMap.values()].sort(
      (a, b) => b.milestones.length - a.milestones.length,
    ),
    attestors: [...attMap.values()].sort(byVolume),
  };
}
