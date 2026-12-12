import { useCallback, useEffect, useState } from "react";

import {
  deserializeAddress,
  pubKeyAddress,
  resolvePaymentKeyHash,
  scriptAddress as scriptAddressObj,
  serializeAddressObj,
  type UTxO,
} from "@meshsdk/core";
import {
  decodeEscrowDatum,
  EscrowContract,
  type DecodedEscrowDatum,
} from "proofrail-off-chain";

import { connectWallet, resolveProvider, type ConnectedWallet } from "./chain";

type EscrowRow = { utxo: UTxO; datum: DecodedEscrowDatum };

const ADA = 1_000_000n;
const short = (s: string, n = 12) => (s.length > n * 2 + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);

export default function App() {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [contract, setContract] = useState<EscrowContract | null>(null);
  const [scriptAddress, setScriptAddress] = useState("");
  const [escrows, setEscrows] = useState<EscrowRow[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // New-escrow form
  const [subjectId, setSubjectId] = useState("");
  const [amountAda, setAmountAda] = useState("10");
  const [deadlineHours, setDeadlineHours] = useState("24");
  const [beneficiary, setBeneficiary] = useState("");

  // Attestation form
  const [attestSubject, setAttestSubject] = useState("");
  const [attestOutcome, setAttestOutcome] = useState("approved");
  const [attestFor, setAttestFor] = useState("");

  const say = useCallback((msg: string) => {
    setLog((l) => [`${new Date().toLocaleTimeString()}  ${msg}`, ...l].slice(0, 30));
  }, []);

  const refresh = useCallback(async () => {
    if (!contract) return;
    const utxos = await contract.getEscrowUtxos();
    const rows = utxos
      .map((u) => ({ utxo: u, datum: decodeEscrowDatum(u) }))
      .filter((r): r is EscrowRow => r.datum !== undefined);
    setEscrows(rows);
  }, [contract]);

  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const provider = resolveProvider();
      const w = await connectWallet();
      const c = new EscrowContract({
        provider,
        network: "preprod",
        wallet: w.api,
      });
      setWallet(w);
      setContract(c);
      setScriptAddress(c.getEscrowAddress());
      setBeneficiary(w.address);
      say(`connected ${w.name} — ${w.address}`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (contract) void refresh().catch(() => {}); }, [contract]);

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
    run("create escrow", async () => {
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
        },
        { lovelace: BigInt(Math.round(Number(amountAda) * 1_000_000)) },
      );
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const attest = () =>
    run("issue attestation", async () => {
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

  const settleRow = (row: EscrowRow, outcome: string) =>
    run(`settle ${row.datum.subjectId}`, async () => {
      if (!contract || !wallet) throw new Error("connect a wallet first");
      const attestationUtxo = await contract.findAttestationUtxo(
        wallet.address,
        row.datum.subjectId,
        outcome,
      );
      if (!attestationUtxo) throw new Error(`no "${outcome}" attestation found`);
      const payout = row.datum.payouts.find((p) => p.outcome === outcome);
      if (!payout) throw new Error(`no payout entry for "${outcome}"`);
      const address = credentialAddress(payout.beneficiary);
      const built = await contract.settleEscrow({
        escrowUtxo: row.utxo,
        attestationUtxo,
        outcome,
        payoutAddress: address,
      });
      await built.sign();
      await built.submit();
      return built.txHash;
    });

  const refundRow = (row: EscrowRow) =>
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

  const now = Date.now();
  return (
    <div className="page">
      <header>
        <h1>ProofRail</h1>
        <p className="tagline">
          Attestation-gated conditional escrow on Cardano preprod — the vault
          settles only when the attestor&rsquo;s signed verdict is consumed in
          the same transaction, or refunds after the deadline.
        </p>
      </header>

      <section className="card">
        {!wallet ? (
          <button onClick={connect} disabled={busy}>
            {busy ? "Connecting…" : "Connect wallet (preprod)"}
          </button>
        ) : (
          <div className="wallet">
            <div><strong>{wallet.name}</strong> <code>{short(wallet.address, 16)}</code></div>
            <div className="dim">escrow script <code>{short(scriptAddress, 16)}</code></div>
          </div>
        )}
        {error && <div className="error">{error}</div>}
      </section>

      {wallet && contract && (
        <>
          <section className="card">
            <h2>New escrow</h2>
            <div className="grid">
              <label>Subject ID <input value={subjectId} onChange={(e) => setSubjectId(e.target.value)} placeholder="bounty-42" /></label>
              <label>Amount (ADA) <input value={amountAda} onChange={(e) => setAmountAda(e.target.value)} /></label>
              <label>Deadline (hours) <input value={deadlineHours} onChange={(e) => setDeadlineHours(e.target.value)} /></label>
              <label>Beneficiary address <input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} /></label>
            </div>
            <p className="dim">You are sponsor and attestor in this demo; payouts: <code>approved</code> → beneficiary, <code>rejected</code> → sponsor.</p>
            <button onClick={create} disabled={busy || !subjectId.trim()}>Lock vault</button>
          </section>

          <section className="card">
            <h2>Issue attestation</h2>
            <div className="grid">
              <label>Subject ID <input value={attestSubject} onChange={(e) => setAttestSubject(e.target.value)} /></label>
              <label>Outcome
                <select value={attestOutcome} onChange={(e) => setAttestOutcome(e.target.value)}>
                  <option value="approved">approved</option>
                  <option value="rejected">rejected</option>
                </select>
              </label>
              <label>Attestor address <input value={attestFor} onChange={(e) => setAttestFor(e.target.value)} placeholder={wallet.address} /></label>
            </div>
            <button onClick={attest} disabled={busy || !attestSubject.trim()}>Publish attestation</button>
          </section>

          <section className="card">
            <h2>Escrows at the script address ({escrows.length})</h2>
            {escrows.length === 0 && <p className="dim">None yet — lock a vault above.</p>}
            {escrows.map((row) => {
              const expired = row.datum.deadline <= now;
              return (
                <div className="escrow" key={`${row.utxo.input.txHash}#${row.utxo.input.outputIndex}`}>
                  <div className="escrow-head">
                    <strong>{row.datum.subjectId}</strong>
                    <span className={expired ? "badge expired" : "badge open"}>
                      {expired ? "expired" : "open"}
                    </span>
                    <span className="dim">deadline {new Date(row.datum.deadline).toLocaleString()}</span>
                  </div>
                  <div className="dim">
                    payouts: {row.datum.payouts.map((p) => p.outcome).join(", ")}
                  </div>
                  <div className="actions">
                    {!expired &&
                      row.datum.payouts.map((p) => (
                        <SettleButton
                          key={p.outcome}
                          label={`Settle “${p.outcome}”`}
                          disabled={busy}
                          onClick={() => settleRow(row, p.outcome)}
                        />
                      ))}
                    {expired && (
                      <button className="warn" onClick={() => refundRow(row)} disabled={busy}>
                        Refund to sponsor
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        </>
      )}

      {log.length > 0 && (
        <section className="card">
          <h2>Activity</h2>
          <ul className="log">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </section>
      )}
    </div>
  );
}

function SettleButton(props: { label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button onClick={props.onClick} disabled={props.disabled}>
      {props.label}
    </button>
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
