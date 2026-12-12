// The rail: one escrow's lifecycle drawn as a consist on a track. The car
// starts at VAULT when the UTxO is created and travels toward TERMINUS —
// the deadline. Past the terminus the vault can only refund.

export function Rail({
  progress,
  live,
}: {
  /** 0 = just locked, 1 = deadline reached. Clamped internally. */
  progress: number;
  live: boolean;
}) {
  const pct = Math.max(0, Math.min(1, progress)) * 100;
  return (
    <div className="rail" aria-hidden>
      <span className="rail-node">VAULT</span>
      <div className="rail-track">
        <div className="rail-fill" style={{ width: `${pct}%` }} />
        <div className={`rail-tick${live ? "" : " dead"}`} style={{ left: "100%" }} />
        <div className={`rail-car${live ? "" : " dead"}`} style={{ left: `${pct}%` }} />
      </div>
      <span className="rail-node">TERMINUS</span>
    </div>
  );
}

export function countdown(deadlineMs: number, now: number): string {
  const ms = deadlineMs - now;
  if (ms <= 0) return "T-00:00:00";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `T-${pad(h)}:${pad(m)}:${pad(sec)}`;
}
