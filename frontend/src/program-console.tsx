import { useMemo, useState } from "react";
import {
  pubKeyAddress,
  scriptAddress as scriptAddressObj,
  serializeAddressObj,
} from "@meshsdk/core";

import { countdown } from "./rail";
import { Seal } from "./seal";
import { Barcode } from "./barcode";
import { Stamp } from "./stamp";
import type { ConnectedWallet } from "./chain";
import type {
  AttestorRecord,
  BeneficiaryRecord,
  LedgerMilestone,
  LedgerStatus,
  ProgramDirectory,
  ProgramSummary,
} from "./program-data";
import type { PublicEscrow } from "./read";

// The operator surfaces: program capital, the milestone ledger, the
// participant directory and the ops desk. Chain data only — every figure
// below is derived from live vaults and spent escrow inputs on preprod.

export type FolioTab = "rail" | "ledger" | "directory" | "ops";

const short = (s: string, n = 10) =>
  s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s;
const scanTx = (hash: string) =>
  `https://preprod.cardanoscan.io/transaction/${hash}`;
const ada = (lovelace: bigint, digits = 0) =>
  (Number(lovelace) / 1e6).toFixed(digits);

const enterprise = (cred: { type: "key" | "script"; hash: string }) =>
  serializeAddressObj(
    cred.type === "key" ? pubKeyAddress(cred.hash) : scriptAddressObj(cred.hash),
    0,
  );

// ---------------------------------------------------------------------------
// Folio tab bar — the sheet's thumb index
// ---------------------------------------------------------------------------

export function FolioTabs(props: {
  tab: FolioTab;
  milestoneCount: number;
  participantCount: number;
  onSelect: (tab: FolioTab) => void;
}) {
  const tabs: { id: FolioTab; label: string; badge?: number }[] = [
    { id: "rail", label: "01 · Live Rail" },
    { id: "ledger", label: "02 · Milestone Ledger", badge: props.milestoneCount },
    { id: "directory", label: "03 · Directory", badge: props.participantCount },
    { id: "ops", label: "04 · Program Ops" },
  ];
  return (
    <nav className="folio-tabs" role="tablist" aria-label="Program folios">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={props.tab === t.id}
          className={`folio-tab${props.tab === t.id ? " active" : ""}`}
          onClick={() => props.onSelect(t.id)}
        >
          {t.label}
          {t.badge !== undefined && <span className="folio-badge">{t.badge}</span>}
        </button>
      ))}
    </nav>
  );
}

// ---------------------------------------------------------------------------
// Program capital strip — banknote-ruled totals + capital flow bar
// ---------------------------------------------------------------------------

export function ProgramStrip({ summary }: { summary: ProgramSummary }) {
  const cells = [
    {
      k: "Committed",
      v: `${ada(summary.totalCommittedLovelace)} ADA`,
      n: `${summary.totalCount} milestone${summary.totalCount === 1 ? "" : "s"}`,
      cls: "",
    },
    {
      k: "Released on proof",
      v: `${ada(summary.releasedLovelace)} ADA`,
      n: `${summary.settledCount} settled`,
      cls: "cap-proof",
    },
    {
      k: "Locked on line",
      v: `${ada(summary.lockedLovelace)} ADA`,
      n: `${summary.proofAboardCount + summary.awaitingCount} live`,
      cls: "cap-ochre",
    },
    {
      k: "Refunded / due",
      v: `${ada(summary.refundedLovelace + summary.refundDueLovelace)} ADA`,
      n: `${summary.refundedCount + summary.refundDueCount} returned`,
      cls: "cap-expired",
    },
  ];
  cells[3].n =
    summary.refundedCount > 0 && summary.refundDueCount > 0
      ? `${summary.refundedCount} refunded · ${summary.refundDueCount} due`
      : summary.refundedCount > 0
        ? `${summary.refundedCount} refunded`
        : summary.refundDueCount > 0
          ? `${summary.refundDueCount} due`
          : "0 returned";
  const total =
    summary.releasedLovelace + summary.lockedLovelace +
    summary.refundDueLovelace + summary.refundedLovelace;
  const pct = (v: bigint) => (total > 0n ? (Number(v) / Number(total)) * 100 : 0);
  return (
    <section className="program-strip" aria-label="Program capital">
      <div className="cap-cells">
        {cells.map((c) => (
          <div key={c.k} className={`cap-cell ${c.cls}`}>
            <span className="cap-k">{c.k}</span>
            <span className="cap-v mono">{c.v}</span>
            <span className="cap-n">{c.n}</span>
          </div>
        ))}
      </div>
      <div className="capital-bar" role="img" aria-label="Capital flow">
        <span className="cap-seg seg-proof" style={{ width: `${pct(summary.releasedLovelace)}%` }} />
        <span className="cap-seg seg-ochre" style={{ width: `${pct(summary.lockedLovelace)}%` }} />
        <span
          className="cap-seg seg-expired"
          style={{ width: `${pct(summary.refundDueLovelace + summary.refundedLovelace)}%` }}
        />
      </div>
      <div className="cap-legend mono">
        <span><i className="lg lg-proof" /> released</span>
        <span><i className="lg lg-ochre" /> locked</span>
        <span><i className="lg lg-expired" /> refunded / due</span>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 02 · Milestone ledger — the timetable of record
// ---------------------------------------------------------------------------

const LEDGER_FILTERS: { id: LedgerStatus | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "proof", label: "Proof Aboard" },
  { id: "open", label: "Awaiting Proof" },
  { id: "settled", label: "Settled" },
  { id: "expired", label: "Refund Due" },
  { id: "refunded", label: "Refunded" },
];

export function MilestoneLedger(props: {
  milestones: LedgerMilestone[];
  now: number;
  onOpenBeneficiary: (credential: string) => void;
  onViewOnRail: (liveIndex: number) => void;
}) {
  const [filter, setFilter] = useState<LedgerStatus | "all">("all");
  const [query, setQuery] = useState("");

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return props.milestones.filter((m) => {
      if (filter !== "all" && m.status !== filter) return false;
      if (!q) return true;
      return (
        m.subjectId.toLowerCase().includes(q) ||
        m.attestor.toLowerCase().includes(q) ||
        (m.outcome ?? "").toLowerCase().includes(q) ||
        m.txHash.toLowerCase().includes(q) ||
        m.lockTxHash.toLowerCase().includes(q) ||
        m.payouts.some((p) => p.beneficiary.hash.toLowerCase().includes(q))
      );
    });
  }, [props.milestones, filter, query]);

  const beneficiaryOf = (m: LedgerMilestone) => {
    if (m.status === "settled" && m.outcome) {
      const p = m.payouts.find((p) => p.outcome === m.outcome);
      if (p) return p.beneficiary;
    }
    return m.payouts[0]?.beneficiary;
  };

  return (
    <section className="folio-panel" aria-label="Milestone ledger">
      <div className="section-head">
        <span className="section-kicker">§ Milestone ledger</span>
        <h2 className="section-title">
          Every vault on record<span className="count">{props.milestones.length}</span>
        </h2>
      </div>
      <div className="ledger-filters">
        {LEDGER_FILTERS.map((f) => (
          <button
            key={f.id}
            className={`ledger-filter${filter === f.id ? " active" : ""}`}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <input
          className="ledger-search mono"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="search subject, credential, tx"
          aria-label="Search the ledger"
        />
      </div>
      <div className="ledger-table-wrap">
        <table className="ledger-table">
          <thead>
            <tr>
              <th>Subject</th>
              <th>Status</th>
              <th className="num">Amount</th>
              <th>Outcome / verdict</th>
              <th>Beneficiary</th>
              <th>Deadline / settled</th>
              <th>Provenance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const ben = beneficiaryOf(m);
              const closed = m.status === "settled" || m.status === "refunded";
              return (
                <tr key={m.key}>
                  <td>
                    <span className="ledger-subject">
                      <Seal seed={`${m.subjectId}:${m.lockTxHash}`} size={26} />
                      <span className="ledger-subject-name" title={m.subjectId}>{m.subjectId}</span>
                    </span>
                  </td>
                  <td><Stamp text={m.statusLabel} state={m.status} /></td>
                  <td className="num mono">{ada(m.lovelace)} ADA</td>
                  <td>
                    {m.outcome ? (
                      <span className={`outcome${m.status !== "refunded" ? " proven" : ""}`}>
                        {m.outcome}
                      </span>
                    ) : (
                      <span className="dim">{m.payouts.length} payouts</span>
                    )}
                  </td>
                  <td>
                    {ben ? (
                      <button
                        className="ledger-link"
                        onClick={() => props.onOpenBeneficiary(ben.hash)}
                        title={ben.hash}
                      >
                        {short(ben.hash, 5)}
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="mono ledger-when">
                    {closed
                      ? m.timestamp
                        ? new Date(m.timestamp).toLocaleDateString()
                        : "—"
                      : m.status === "expired"
                        ? countdown(m.deadline, props.now)
                        : new Date(m.deadline).toLocaleDateString()}
                  </td>
                  <td className="ledger-prov">
                    <a href={scanTx(m.txHash)} target="_blank" rel="noreferrer">
                      tx {short(m.txHash, 4)}
                    </a>
                    {m.liveIndex !== undefined && (
                      <button
                        className="ledger-link"
                        onClick={() => props.onViewOnRail(m.liveIndex!)}
                      >
                        rail
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="ledger-empty">No entries match this ruling.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// 03 · Directory — builders & attestors of record
// ---------------------------------------------------------------------------

export function Directory(props: {
  directory: ProgramDirectory;
  selected: string | null;
  onSelect: (credential: string | null) => void;
}) {
  const { beneficiaries, attestors } = props.directory;
  const selected = beneficiaries.find((b) => b.credential === props.selected) ?? null;

  return (
    <section className="folio-panel" aria-label="Directory">
      <div className="section-head">
        <span className="section-kicker">§ Directory</span>
        <h2 className="section-title">
          Participants of record
          <span className="count">{beneficiaries.length + attestors.length}</span>
        </h2>
      </div>

      {selected && <BuilderRecord rec={selected} onClose={() => props.onSelect(null)} />}

      <h3 className="dir-sub">Beneficiaries — builders</h3>
      {beneficiaries.length === 0 && <p className="dim">No beneficiaries on record yet.</p>}
      <div className="dir-grid">
        {beneficiaries.map((b) => (
          <button
            key={b.credential}
            className={`dir-card${props.selected === b.credential ? " active" : ""}`}
            onClick={() =>
              props.onSelect(props.selected === b.credential ? null : b.credential)
            }
          >
            <Seal seed={`builder:${b.credential}`} size={42} />
            <span className="dir-card-body">
              <span className="mono dir-card-hash">{short(b.credential, 10)}</span>
              <span className="dir-card-meta">
                {b.milestones.length} milestone{b.milestones.length === 1 ? "" : "s"} ·{" "}
                {ada(b.earnedLovelace)} ADA earned
              </span>
            </span>
          </button>
        ))}
      </div>

      <h3 className="dir-sub">Attestors — verifiers</h3>
      {attestors.length === 0 && <p className="dim">No attestors on record yet.</p>}
      <div className="dir-attestors">
        {attestors.map((a) => (
          <AttestorRow key={a.vkh} rec={a} />
        ))}
      </div>
    </section>
  );
}

function BuilderRecord({ rec, onClose }: { rec: BeneficiaryRecord; onClose: () => void }) {
  const address = enterprise({ type: rec.credentialType, hash: rec.credential });
  return (
    <article className="builder-record">
      <button className="builder-close" onClick={onClose} aria-label="Close builder record">
        close
      </button>
      <div className="builder-head">
        <span className="seal-rotor">
          <Seal seed={`builder:${rec.credential}`} size={64} />
        </span>
        <div className="builder-id">
          <h3>Builder record</h3>
          <code className="builder-addr">{address}</code>
        </div>
      </div>
      <div className="builder-stats">
        <div className="meta-cell">
          <span className="meta-k">earned (settled)</span>
          <span className="meta-v mono">{ada(rec.earnedLovelace)} ADA</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">pending (locked)</span>
          <span className="meta-v mono">{ada(rec.pendingLovelace)} ADA</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">milestones</span>
          <span className="meta-v mono">{rec.milestones.length}</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">settlement rate</span>
          <span className="meta-v mono">
            {rec.completionRate === null ? "—" : `${rec.completionRate}%`}
          </span>
        </div>
      </div>
      <div className="builder-stub">
        <Barcode seed={rec.credential} className="barcode" />
      </div>
      <ul className="builder-history">
        {rec.milestones.map((m) => (
          <li key={m.key}>
            <Stamp text={m.statusLabel} state={m.status} />
            <span className="builder-hist-subject">{m.subjectId}</span>
            <span className="mono">{ada(m.lovelace)} ADA</span>
            <a href={scanTx(m.txHash)} target="_blank" rel="noreferrer">
              tx {short(m.txHash, 6)}
            </a>
          </li>
        ))}
      </ul>
    </article>
  );
}

function AttestorRow({ rec }: { rec: AttestorRecord }) {
  const address = enterprise({ type: "key", hash: rec.vkh });
  return (
    <article className="attestor-card">
      <div className="attestor-head">
        <Seal seed={`attestor:${rec.vkh}`} size={42} />
        <div className="attestor-id">
          <span className="mono">{short(rec.vkh, 14)}</span>
          <code className="attestor-addr">{address}</code>
        </div>
      </div>
      <div className="attestor-stats mono">
        <span>assigned {rec.assignedCount}</span>
        <span className="att-proof">settled {rec.settledCount}</span>
        <span>proof aboard {rec.proofAboardCount}</span>
        <span>awaiting {rec.awaitingCount}</span>
        <span className="att-expired">
          expired/refunded {rec.refundDueCount + rec.refundedCount}
        </span>
        <span className="att-vol">{ada(rec.totalVolumeLovelace)} ADA governed</span>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// 04 · Program ops — funding presets, economics, builder & attestation wire
// ---------------------------------------------------------------------------

export function ProgramOps(props: {
  summary: ProgramSummary;
  wallet: ConnectedWallet | null;
  busy: boolean;
  liveRows: (PublicEscrow & { proofs: Set<string> })[];
  subjectId: string;
  amountAda: string;
  deadlineHours: string;
  beneficiary: string;
  feeRecipient: string;
  feeBps: string;
  attestSubject: string;
  attestOutcome: string;
  attestFor: string;
  log: string[];
  setSubjectId: (v: string) => void;
  setAmountAda: (v: string) => void;
  setDeadlineHours: (v: string) => void;
  setBeneficiary: (v: string) => void;
  setFeeRecipient: (v: string) => void;
  setFeeBps: (v: string) => void;
  setAttestSubject: (v: string) => void;
  setAttestOutcome: (v: string) => void;
  setAttestFor: (v: string) => void;
  onConnect: () => void;
  onCreate: () => void;
  onAttest: () => void;
}) {
  const { summary: s, wallet, busy, liveRows } = props;
  const selected = liveRows.find((r) => r.datum.subjectId === props.attestSubject);
  const outcomes = selected ? selected.datum.payouts.map((p) => p.outcome) : ["approved", "rejected"];

  const presets = [
    { label: "Grant tranche", subject: "grant-m1", ada: "50", hours: "168" },
    { label: "Bounty payout", subject: "bounty-42", ada: "25", hours: "72" },
    { label: "Agent deliverable", subject: "agent-task-1", ada: "10", hours: "24" },
  ];

  return (
    <section className="folio-panel" aria-label="Program ops">
      <div className="section-head">
        <span className="section-kicker">§ Program ops</span>
        <h2 className="section-title">The operator desk</h2>
      </div>

      <div className="ops-economics">
        <div className="meta-cell">
          <span className="meta-k">committed</span>
          <span className="meta-v mono">{ada(s.totalCommittedLovelace)} ADA · {s.totalCount}</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">released on proof</span>
          <span className="meta-v mono">{ada(s.releasedLovelace)} ADA · {s.settledCount}</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">on-chain settlement fee</span>
          <span className="meta-v mono">{ada(s.enforcedFeesLovelace, 2)} ADA collected</span>
          <span className="meta-k ops-fee-note">
            enforced in validator · 0% on refund · {ada(s.lockedFeePotentialLovelace, 2)} ADA on active fee-bearing vaults
          </span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">escrows</span>
          <span className="meta-v mono">
            {s.liveCount} live · {s.settledCount + s.refundedCount} closed
          </span>
        </div>
      </div>

      <section className="panel">
        <h2 className="panel-title"><span className="step">01</span> Consist builder — lock a vault</h2>
        <div className="preset-row">
          {presets.map((p) => (
            <button
              key={p.subject}
              className="ghost preset"
              onClick={() => {
                props.setSubjectId(p.subject);
                props.setAmountAda(p.ada);
                props.setDeadlineHours(p.hours);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="grid">
          <label>Subject ID <input value={props.subjectId} onChange={(e) => props.setSubjectId(e.target.value)} placeholder="bounty-42" /></label>
          <label>Amount (ADA) <input value={props.amountAda} onChange={(e) => props.setAmountAda(e.target.value)} /></label>
          <label>Deadline (hours) <input value={props.deadlineHours} onChange={(e) => props.setDeadlineHours(e.target.value)} /></label>
          <label>Beneficiary address <input value={props.beneficiary} onChange={(e) => props.setBeneficiary(e.target.value)} /></label>
          <label>Fee bps (0 = fee-free) <input value={props.feeBps} onChange={(e) => props.setFeeBps(e.target.value)} placeholder="100" /></label>
          <label>Fee recipient address <input value={props.feeRecipient} onChange={(e) => props.setFeeRecipient(e.target.value)} placeholder="defaults to your wallet" /></label>
        </div>
        <p className="dim">Subjects name the work — <code>grant-m2</code>, <code>bounty-42</code>, <code>agent-task-7</code>. Payouts: <code>approved</code> → beneficiary, <code>rejected</code> → sponsor. You are sponsor and attestor. Fee bps is enforced on-chain at settle — never on refund.</p>
        {wallet ? (
          <button onClick={props.onCreate} disabled={busy || !props.subjectId.trim()}>Lock vault</button>
        ) : (
          <button onClick={props.onConnect} disabled={busy}>Connect wallet to lock vault</button>
        )}
      </section>

      <section className="panel">
        <h2 className="panel-title"><span className="step">02</span> Attestation wire — publish a verdict</h2>
        <div className="grid">
          <label>
            Subject ID
            <input
              value={props.attestSubject}
              onChange={(e) => {
                props.setAttestSubject(e.target.value);
                const match = liveRows.find((r) => r.datum.subjectId === e.target.value);
                if (match && !match.datum.payouts.some((p) => p.outcome === props.attestOutcome)) {
                  const first = match.datum.payouts[0];
                  if (first) props.setAttestOutcome(first.outcome);
                }
              }}
              list="live-subjects"
              placeholder="bounty-ui-demo"
            />
            <datalist id="live-subjects">
              {liveRows.map((r) => (
                <option key={r.datum.subjectId} value={r.datum.subjectId} />
              ))}
            </datalist>
          </label>
          <label>
            Outcome
            <select value={props.attestOutcome} onChange={(e) => props.setAttestOutcome(e.target.value)}>
              {outcomes.map((o) => (
                <option key={o} value={o}>{o}</option>
              ))}
            </select>
          </label>
          <label>Attestor address <input value={props.attestFor} onChange={(e) => props.setAttestFor(e.target.value)} /></label>
        </div>
        {wallet ? (
          <button onClick={props.onAttest} disabled={busy || !props.attestSubject.trim()}>Publish attestation</button>
        ) : (
          <button onClick={props.onConnect} disabled={busy}>Connect wallet to publish verdict</button>
        )}
      </section>

      {props.log.length > 0 && (
        <section className="panel">
          <h2 className="panel-title">Signal log</h2>
          <ul className="log">{props.log.map((l) => <li key={l}>{l}</li>)}</ul>
        </section>
      )}
    </section>
  );
}
