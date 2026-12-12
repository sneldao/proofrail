// The line at a glance: every live consist parked on a single track at its
// lifecycle position — 0% is VAULT (just locked), 100% is TERMINUS (the
// deadline). One glance replaces reading every countdown.

export type OverviewState = "open" | "proof" | "expired";

export type OverviewCar = {
  id: string;
  /** Row index — used to deep-link to the consist card. */
  index: number;
  /** 0..100 — position along the track. */
  pct: number;
  state: OverviewState;
  countdown: string;
};

export function LineOverview({
  cars,
  onSelect,
}: {
  cars: OverviewCar[];
  onSelect?: (index: number) => void;
}) {
  if (cars.length === 0) return null;
  return (
    <div className="overview">
      <div className="overview-rail">
        <span className="ov-node">VAULT</span>
        <div className="ov-line">
          <span className="ov-end left" />
          <span className="ov-end right" />
          {cars.map((car, i) => (
            <button
              key={car.id}
              type="button"
              className={`ov-car ov-${car.state}${i % 2 ? " ov-flip" : ""}`}
              style={{ left: `${car.pct}%` }}
              title={`${car.id} — ${car.countdown} — jump to consist`}
              onClick={() => onSelect?.(car.index)}
            >
              <span className="ov-label">{car.id}</span>
              <span className="ov-body">
                <span className="ov-dot" />
              </span>
            </button>
          ))}
        </div>
        <span className="ov-node">TERMINUS</span>
      </div>
    </div>
  );
}
