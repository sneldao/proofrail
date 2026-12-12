// Ledger ticker tape: a marquee of live chain readouts. The track is
// duplicated so the CSS loop is seamless; animation is killed under
// prefers-reduced-motion (the first copy still reads fine).

export function Ticker({ items }: { items: string[] }) {
  const row = [...items, ...items];
  return (
    <div className="ticker" aria-hidden>
      <div className="ticker-track">
        {row.map((item, i) => (
          <span key={i} className="ticker-item">
            {item}
            <span className="ticker-sep">◆</span>
          </span>
        ))}
      </div>
    </div>
  );
}
