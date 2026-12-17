import { useCallback, useEffect, useRef, useState } from "react";

import {
  deserializeAddress,
  pubKeyAddress,
  resolvePaymentKeyHash,
  scriptAddress as scriptAddressObj,
  serializeAddressObj,
} from "@meshsdk/core";
import { EscrowContract } from "proofrail-off-chain";
import type { EscrowProvider } from "proofrail-off-chain";

import { connectWallet, resolveProvider, type ConnectedWallet } from "./chain";
import { Guilloche } from "./guilloche";
import { initMotion, refreshMotion, scrollToElement } from "./motion";
import {
  attestedOutcomes,
  escrowScriptAddress,
  loadEscrowHistory,
  loadEscrows,
  utxoLabel,
  type ClosedEscrow,
  type PublicEscrow,
} from "./read";
import {
  buildDirectory,
  buildLedgerMilestones,
  buildProgramSummary,
} from "./program-data";
import {
  Directory,
  FolioTabs,
  MilestoneLedger,
  ProgramOps,
  ProgramStrip,
  type FolioTab,
} from "./program-console";
import { Rail, countdown } from "./rail";
import { Seal } from "./seal";
import { Barcode } from "./barcode";
import { LineOverview, type OverviewCar } from "./line-overview";
import { RouteMap } from "./route-map";
import { Stamp } from "./stamp";
import { Ticker } from "./ticker";

type Row = PublicEscrow & { proofs: Set<string> };

const short = (s: string, n = 12) =>
  s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s;
const scanTx = (hash: string) =>
  `https://preprod.cardanoscan.io/transaction/${hash}`;

export default function App() {
  const [provider, setProvider] = useState<EscrowProvider | null>(null);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [contract, setContract] = useState<EscrowContract | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [tip, setTip] = useState<{ height: number; time: number } | null>(null);
  const [history, setHistory] = useState<ClosedEscrow[]>([]);
  const [tab, setTab] = useState<FolioTab>(() => {
    const h = window.location.hash.replace("#", "");
    return h === "ledger" || h === "directory" || h === "ops" ? h : "rail";
  });
  const [selectedCredential, setSelectedCredential] = useState<string | null>(null);
  const [onboarded, setOnboarded] = useState(() => {
    try {
      return localStorage.getItem("proofrail-onboarded") === "1";
    } catch {
      return false;
    }
  });

  // New-escrow form
  const [subjectId, setSubjectId] = useState("");
  const [amountAda, setAmountAda] = useState("10");
  const [deadlineHours, setDeadlineHours] = useState("24");
  const [beneficiary, setBeneficiary] = useState("");
  const [feeRecipient, setFeeRecipient] = useState("");
  const [feeBps, setFeeBps] = useState("100");

  // Attestation form
  const [attestSubject, setAttestSubject] = useState("");
  const [attestOutcome, setAttestOutcome] = useState("approved");
  const [attestFor, setAttestFor] = useState("");

  const providerRef = useRef<EscrowProvider | null>(null);
  providerRef.current = provider;
  const walletRef = useRef<ConnectedWallet | null>(null);
  walletRef.current = wallet;

  const say = useCallback((msg: string) => {
    setLog((l) => [`${new Date().toLocaleTimeString()}  ${msg}`, ...l].slice(0, 30));
  }, []);

  // Provider + 1s clock for countdowns and rail progress.
  useEffect(() => {
    initMotion();
    try {
      setProvider(resolveProvider());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);

  // Live chain tip for the ticker — refreshed every 30s.
  useEffect(() => {
    const p = providerRef.current;
    if (!p) return;
    let dead = false;
    const pull = () =>
      (p.fetchLatestBlock?.() ?? Promise.resolve(null))
        .then((b) => { if (!dead && b) setTip({ height: b.height ?? 0, time: b.time }); })
        .catch(() => {});
    void pull();
    const iv = window.setInterval(pull, 30_000);
    return () => { dead = true; window.clearInterval(iv); };
  }, [provider]);

  const refresh = useCallback(async () => {
    const p = providerRef.current;
    if (!p) return;
    const escrows = await loadEscrows(p);
    const extra = walletRef.current ? [walletRef.current.address] : [];
    const enriched = await Promise.all(
      escrows.map(async (e) => ({
        ...e,
        proofs: await attestedOutcomes(p, e.datum, extra),
      })),
    );
    setRows(enriched);
    setLoading(false);
    void loadEscrowHistory(escrowScriptAddress(p)).then(setHistory);
  }, []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (provider) void refresh().catch((e) => { setError(String(e)); setLoading(false); }); }, [provider]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (contract) void refresh().catch(() => {}); }, [contract]);

  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const p = providerRef.current;
      if (!p) throw new Error("provider not configured");
      const w = await connectWallet();
      const c = new EscrowContract({ provider: p, network: "preprod", wallet: w.api });
      setWallet(w);
      setContract(c);
      setBeneficiary(w.address);
      setFeeRecipient(w.address);
      setAttestFor(w.address);
      say(`connected ${w.name} — ${w.address}`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(true);
    setError("");
    try {
      const hash = await fn();
      say(`${label} confirmed — ${hash}`);
      await refresh();
    } catch (e) {
      setError(`${label} failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run("lock vault", async () => {
      if (!contract || !wallet) throw new Error("connect a wallet first");
      const vkh = resolvePaymentKeyHash(wallet.address);
      const cred = (address: string) => {
        const d = deserializeAddress(address);
        return typeof d.pubKeyHash === "string" && d.pubKeyHash
          ? ({ type: "key", hash: d.pubKeyHash } as const)
          : typeof d.scriptHash === "string" && d.scriptHash
            ? ({ type: "script", hash: d.scriptHash } as const)
            : undefined;
      };
      const ben = cred(beneficiary || wallet.address);
      const self = cred(wallet.address);
      if (!ben || !self) throw new Error("could not read payment credentials");
      // On-chain settlement fee (v2): enforced at settle, never on refund.
      // 0 bps or an empty recipient = fee-free vault.
      const bps = Number(feeBps.trim() || "0");
      if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) {
        throw new Error("fee bps must be an integer in 0..10000");
      }
      let fee;
      if (bps > 0) {
        const rec = cred(feeRecipient.trim() || wallet.address);
        if (!rec) throw new Error("could not read the fee recipient address");
        fee = { recipient: rec, bps };
      }
      const built = await contract.createEscrow(
        {
          sponsor: self,
          attestor: vkh,
          subjectId: subjectId.trim(),
          payouts: [
            { outcome: "approved", beneficiary: ben },
            { outcome: "rejected", beneficiary: self },
          ],
          deadline: Date.now() + Number(deadlineHours) * 3_600_000,
          fee,
        },
        { lovelace: BigInt(Math.round(Number(amountAda) * 1_000_000)) },
      );
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const attest = () =>
    run("publish attestation", async () => {
      if (!contract || !wallet) throw new Error("connect a wallet first");
      const address = attestFor.trim() || wallet.address;
      const built = await contract.issueAttestation({
        attestorAddress: address,
        subjectId: attestSubject.trim(),
        outcome: attestOutcome,
      });
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const settleRow = (row: Row, outcome: string) =>
    run(`settle ${row.datum.subjectId}`, async () => {
      if (!contract || !wallet) throw new Error("connect a wallet first");
      const attestationUtxo = await contract.findAttestationUtxo(
        wallet.address,
        row.datum.subjectId,
        outcome,
      );
      if (!attestationUtxo) throw new Error(`no "${outcome}" attestation found at ${short(wallet.address, 8)}`);
      const payout = row.datum.payouts.find((p) => p.outcome === outcome);
      if (!payout) throw new Error(`no payout entry for "${outcome}"`);
      const built = await contract.settleEscrow({
        escrowUtxo: row.utxo,
        attestationUtxo,
        outcome,
        payoutAddress: credentialAddress(payout.beneficiary),
        // v2: when the datum charges a fee, pay the fee leg to an enterprise
        // address carrying the fee recipient's payment credential.
        feeAddress:
          row.datum.fee && row.datum.fee.bps > 0
            ? credentialAddress(row.datum.fee.recipient)
            : undefined,
      });
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const refundRow = (row: Row) =>
    run(`refund ${row.datum.subjectId}`, async () => {
      if (!contract || !wallet) throw new Error("connect a wallet first");
      const built = await contract.refundEscrow({
        escrowUtxo: row.utxo,
        refundAddress: wallet.address,
      });
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const scriptAddress = provider ? escrowScriptAddress(provider) : "";

  const milestones = buildLedgerMilestones(rows, history, now);
  const summary = buildProgramSummary(milestones);
  const directory = buildDirectory(milestones);

  const gotoTab = useCallback((t: FolioTab) => {
    setTab(t);
    if (window.location.hash !== `#${t}`) {
      window.history.replaceState(null, "", `#${t}`);
    }
    if (t === "rail") requestAnimationFrame(() => refreshMotion());
  }, []);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.replace("#", "");
      if (h === "rail" || h === "ledger" || h === "directory" || h === "ops") {
        setTab(h);
      }
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const viewOnRail = (idx: number) => {
    gotoTab("rail");
    requestAnimationFrame(() => {
      const el = document.getElementById(`consist-${idx}`);
      if (el) scrollToElement(el);
    });
  };

  const openBeneficiary = (credential: string) => {
    setSelectedCredential(credential);
    gotoTab("directory");
  };

  const vaulted = rows.reduce((acc, r) => {
    const v = r.utxo.output.amount.find((a) => a.unit === "lovelace");
    return acc + (v ? Number(v.quantity) : 0);
  }, 0);
  const tickerItems = [
    "PREPROD · CARDANO",
    tip ? `TIP ${tip.height.toLocaleString()}` : "",
    tip ? `BLOCK ${new Date(tip.time * 1000).toISOString().slice(11, 19)} UTC` : "",
    `CONSISTS ${rows.length}`,
    `VAULTED ${(vaulted / 1e6).toFixed(2)} ADA`,
    `SETTLED ${summary.settledCount} · ${(Number(summary.releasedLovelace) / 1e6).toFixed(0)} ADA`,
    scriptAddress ? `SCRIPT ${short(scriptAddress, 10)}` : "",
  ].filter(Boolean) as string[];

  const overviewCars: OverviewCar[] = rows.map((row, idx) => {
    const expired = row.datum.deadline <= now;
    const span = row.datum.deadline - row.lockedAt;
    const p =
      row.lockedAt > 0 && span > 0
        ? (now - row.lockedAt) / span
        : expired
          ? 1
          : 0;
    return {
      id: row.datum.subjectId,
      index: idx,
      pct: Math.max(0, Math.min(1, p)) * 100,
      state: expired ? "expired" : row.proofs.size > 0 ? "proof" : "open",
      countdown: countdown(row.datum.deadline, now),
    };
  });

  return (
    <>
      <Guilloche />
      <main className="sheet">
      <header className="masthead">
        <div className="masthead-main">
          <div className="masthead-kicker">
            <span>Cardano · eUTXO settlement rail</span>
            <span className="kicker-clock">
              LEDGER {new Date(now).toISOString().slice(11, 19)} UTC
            </span>
            <span className="reg">Ledger Nº 001 — Preprod</span>
          </div>
          <h1 className="wordmark">
            Proof<span className="wordmark-rail">Rail</span>
          </h1>
          <p className="wordmark-sub">proof-gated milestone payments</p>
          <p className="tagline">
            A grant tranche, bounty payout or agent deliverable pays out{' '}
            <em>only</em> when the attestor&rsquo;s verdict is consumed in the
            same transaction — otherwise it refunds itself after the deadline.
          </p>
          <div className="hero-actions">
            {!wallet && (
              <button className="connect-cta" onClick={connect} disabled={busy || !provider}>
                {busy ? "Connecting…" : "Connect wallet to work the rail"}
              </button>
            )}
            <span className="chip">PREPROD</span>
            <span className="chip dim-chip" title={scriptAddress}>
              script {short(scriptAddress, 10)}
            </span>
            <span className="chip live-chip">{rows.length} live</span>
          </div>
          <p className="hero-note">
            {wallet ? (
              <>
                You're on the footplate —{" "}
                <button className="hero-note-link" onClick={() => gotoTab("ops")}>
                  open Program Ops
                </button>{" "}
                to lock a vault or publish a verdict.
              </>
            ) : (
              "The rail is public — reads need no wallet. Sign to move a consist."
            )}
          </p>
          {wallet && (
            <div className="wallet-bar">
              <Seal seed={wallet.address} size={34} />
              <div>
                <div className="wallet-name">{wallet.name}</div>
                <code className="wallet-addr">{wallet.address}</code>
              </div>
              <span className="chip">sponsor · attestor · beneficiary</span>
            </div>
          )}
          {error && <div className="error">{error}</div>}
        </div>
        <div className="hero-art" aria-hidden>
          <div className="hero-seal">
            <span className="seal-rotor seal-rotor-lg">
              <Seal seed="proofrail-master-seal" size={280} />
            </span>
            <span className="hero-seal-ring r1" />
            <span className="hero-seal-ring r2" />
          </div>
          <p className="hero-art-caption">
            specimen seal — every escrow mints its own<br />
            <span className="mono">guilloché · seed-derived</span>
          </p>
        </div>
      </header>

      {!onboarded && (
        <OnboardNote
          onDismiss={() => {
            setOnboarded(true);
            try {
              localStorage.setItem("proofrail-onboarded", "1");
            } catch {
              /* private mode — it will simply show again next visit */
            }
          }}
        />
      )}

      <Ticker items={tickerItems} />

      <ProgramStrip summary={summary} />

      <FolioTabs
        tab={tab}
        milestoneCount={milestones.length}
        participantCount={directory.beneficiaries.length + directory.attestors.length}
        onSelect={gotoTab}
      />

      {/* The rail folio stays mounted — RouteMap's GSAP ScrollTrigger binds to
          its DOM — and is hidden rather than unmounted when other folios show. */}
      <div className={tab === "rail" ? "" : "folio-hidden"}>
      <section>
        <div className="section-head reveal">
          <span className="section-kicker">§ The line</span>
          <h2 className="section-title">One route, three stations</h2>
        </div>
        <RouteMap />
      </section>

      <section className="consists">
        <div className="section-head reveal">
          <span className="section-kicker">§ Live consists</span>
          <h2 className="section-title">
            Consists on the line<span className="count">{rows.length}</span>
          </h2>
        </div>
        <LineOverview
          cars={overviewCars}
          onSelect={(i) => {
            const el = document.getElementById(`consist-${i}`);
            if (el) scrollToElement(el);
          }}
        />
        {loading && (
          <div className="skeletons" aria-label="Reading the ledger">
            <div className="skeleton consist-skeleton" />
            <div className="skeleton consist-skeleton" />
          </div>
        )}
        {!loading && rows.length === 0 && (
          <div className="empty">
            <Seal seed="proofrail-empty" size={72} tone="var(--muted)" />
            <p>No live escrows at the script address yet.</p>
            {wallet && <p className="dim">Lock the first vault below.</p>}
          </div>
        )}
        {rows.map((row, i) => (
          <EscrowCard
            key={`${row.utxo.input.txHash}#${row.utxo.input.outputIndex}`}
            row={row}
            now={now}
            busy={busy}
            canAct={!!wallet}
            index={i}
            onSettle={(outcome) => settleRow(row, outcome)}
            onRefund={() => refundRow(row)}
          />
        ))}
      </section>
      </div>

      {tab === "ledger" && (
        <MilestoneLedger
          milestones={milestones}
          now={now}
          onOpenBeneficiary={openBeneficiary}
          onViewOnRail={viewOnRail}
        />
      )}

      {tab === "directory" && (
        <Directory
          directory={directory}
          selected={selectedCredential}
          onSelect={setSelectedCredential}
        />
      )}

      {tab === "ops" && (
        <ProgramOps
          summary={summary}
          wallet={wallet}
          busy={busy}
          liveRows={rows}
          subjectId={subjectId}
          amountAda={amountAda}
          deadlineHours={deadlineHours}
          beneficiary={beneficiary}
          feeRecipient={feeRecipient}
          feeBps={feeBps}
          attestSubject={attestSubject}
          attestOutcome={attestOutcome}
          attestFor={attestFor}
          log={log}
          setSubjectId={setSubjectId}
          setAmountAda={setAmountAda}
          setDeadlineHours={setDeadlineHours}
          setBeneficiary={setBeneficiary}
          setFeeRecipient={setFeeRecipient}
          setFeeBps={setFeeBps}
          setAttestSubject={setAttestSubject}
          setAttestOutcome={setAttestOutcome}
          setAttestFor={setAttestFor}
          onConnect={connect}
          onCreate={create}
          onAttest={attest}
        />
      )}

      <footer className="foot">
        <span>proofrail · cardano devx hackathon 2026</span>
        <a href="https://github.com/sneldao/proofrail" target="_blank" rel="noreferrer">github.com/sneldao/proofrail</a>
      </footer>
      </main>
    </>
  );
}

// First-visit orientation — a platform notice in the timetable register.
// Shown once (localStorage), dismissible, and gone forever after. It teaches
// the three-beat mental model without a wizard.
function OnboardNote({ onDismiss }: { onDismiss: () => void }) {
  const steps: [string, string][] = [
    ["01", "Read the rail — every consist is a milestone waiting on its verdict: public chain data, no wallet needed."],
    ["02", "Connect a CIP-30 wallet — Lace, Eternl, Typhon. In the demo one wallet plays sponsor, attestor and beneficiary."],
    ["03", "Publish a verdict — the attestation UTxO settles the vault, or the deadline refunds it. The consist moves."],
  ];
  return (
    <aside className="onboard" role="note" aria-label="How to read the rail">
      <button className="onboard-dismiss" onClick={onDismiss} aria-label="Dismiss orientation">
        noted — begin reading
      </button>
      <div className="onboard-head">
        <span className="section-kicker">Conductor&rsquo;s note</span>
        <h2>Three beats, then the rail runs itself</h2>
      </div>
      <ol className="onboard-steps">
        {steps.map(([n, text]) => (
          <li key={n}>
            <span className="onboard-n mono">{n}</span>
            <span>{text}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}

function EscrowCard(props: {
  row: Row;
  now: number;
  busy: boolean;
  canAct: boolean;
  index: number;
  onSettle: (outcome: string) => void;
  onRefund: () => void;
}) {
  const { row, now } = props;
  const { datum, utxo, lockedAt, proofs } = row;
  const expired = datum.deadline <= now;
  const urgent = !expired && datum.deadline - now < 3_600_000;
  const state = expired ? "expired" : proofs.size > 0 ? "proof" : "open";
  const status = expired ? "REFUND DUE" : proofs.size > 0 ? "PROOF ABOARD" : "AWAITING PROOF";

  const span = datum.deadline - lockedAt;
  const progress =
    lockedAt > 0 && span > 0 ? (now - lockedAt) / span : expired ? 1 : 0;

  const value = utxo.output.amount.find((a) => a.unit === "lovelace");
  const lovelace = value ? BigInt(value.quantity) : 0n;

  return (
    <article
      id={`consist-${props.index}`}
      className={`consist consist-enter${expired ? " expired" : ""}`}
      style={{ animationDelay: `${props.index * 90}ms` }}
    >
      <div className="consist-top">
        <span className="seal-rotor">
          <Seal seed={`${datum.subjectId}:${utxo.input.txHash}`} size={58} tone={expired ? "var(--muted)" : "var(--signal)"} />
        </span>
        <div className="consist-id">
          <h3>{datum.subjectId}</h3>
          <div className="consist-sub">
            <span className="mono">{(Number(lovelace) / 1e6).toFixed(0)} ADA</span>
            <span className="mono dim">{utxoLabel(utxo)}</span>
          </div>
        </div>
        <div className="status">
          <Stamp text={status} state={state} />
        </div>
      </div>

      <Rail progress={progress} live={!expired} />

      <div className="consist-meta">
        <div className="meta-cell">
          <span className="meta-k">time to terminus</span>
          <span className={`meta-v mono${urgent ? " urgent" : ""}`}>{countdown(datum.deadline, now)}</span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">payouts</span>
          <span className="meta-v">
            {datum.payouts.map((p) => (
              <span key={p.outcome} className={`outcome${proofs.has(p.outcome) ? " proven" : ""}`}>
                {p.outcome}
                {proofs.has(p.outcome) ? " ✓" : ""}
              </span>
            ))}
          </span>
        </div>
        <div className="meta-cell">
          <span className="meta-k">locked</span>
          <span className="meta-v mono">{lockedAt ? new Date(lockedAt).toLocaleString() : "—"}</span>
        </div>
      </div>

      <div className="consist-foot">
        <span className="consist-stub-label">admit one · settlement stub</span>
        <Barcode seed={utxo.input.txHash} className="barcode" />
      </div>

      <details className="instrument">
        <summary>Instrument — datum &amp; provenance</summary>
        <div className="instrument-grid">
          <div><span>sponsor</span><code>{datum.sponsor.hash.slice(0, 20)}…</code></div>
          <div><span>attestor vkh</span><code>{datum.attestor.slice(0, 20)}…</code></div>
          <div><span>deadline</span><code>{new Date(datum.deadline).toISOString()}</code></div>
          <div><span>outpoint</span><code>{utxo.input.txHash}#{utxo.input.outputIndex}</code></div>
          <div className="wide">
            <span>settlement fee</span>
            <code>
              {datum.fee
                ? `${(datum.fee.bps / 100).toFixed(2)}% (${datum.fee.bps} bps) → ${datum.fee.recipient.hash.slice(0, 20)}…`
                : "0% (fee-free)"}
            </code>
          </div>
          <div className="wide"><span>tx</span><a href={scanTx(utxo.input.txHash)} target="_blank" rel="noreferrer">{utxo.input.txHash}</a></div>
        </div>
      </details>

      {props.canAct && (
        <div className="actions">
          {!expired &&
            datum.payouts.map((p) => (
              <button
                key={p.outcome}
                className={proofs.has(p.outcome) ? "proven" : ""}
                onClick={() => props.onSettle(p.outcome)}
                disabled={props.busy}
              >
                Settle “{p.outcome}”{proofs.has(p.outcome) ? " · proof aboard" : ""}
              </button>
            ))}
          {expired && (
            <button className="warn" onClick={props.onRefund} disabled={props.busy}>
              Refund to sponsor — deadline passed
            </button>
          )}
        </div>
      )}
    </article>
  );
}

// A payment credential back into a spendable enterprise address (payment
// credential only, no stake part). Preprod uses network id 0. This mirrors
// what the validator pays: bare payment credentials.
function credentialAddress(cred: { type: "key" | "script"; hash: string }): string {
  const addr =
    cred.type === "key" ? pubKeyAddress(cred.hash) : scriptAddressObj(cred.hash);
  return serializeAddressObj(addr, 0);
}
