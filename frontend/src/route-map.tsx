// The line, drawn: a transit-map diagram of the escrow lifecycle.
// LOCK → ATTEST → TERMINUS on the main line; TERMINUS branches to
// SETTLE (proof aboard) and REFUND (deadline missed). GSAP scroll-scrubs
// the train along the main path while stations light in sequence.
// All motion is driven from motion.ts — this file is pure markup.

export function RouteMap() {
  return (
    <div className="route-scene">
      <svg className="route-map" viewBox="0 0 960 250" role="img"
        aria-label="Transit map: lock, attest, terminus branching to settle or refund">
        <defs>
          <pattern id="sleeper" width="18" height="8" patternUnits="userSpaceOnUse">
            <rect x="0" y="0" width="2" height="8" fill="rgba(44,36,27,0.35)" />
          </pattern>
        </defs>

        {/* main line */}
        <path id="routeMain" d="M 80 105 H 880" fill="none"
          stroke="var(--ink)" strokeWidth="5" strokeLinecap="round" />
        <path d="M 80 105 H 880" fill="none"
          stroke="rgba(248,240,218,0.85)" strokeWidth="1.4"
          strokeDasharray="10 14" />

        {/* invisible travel path — the consist stops at TERMINUS, not the
            end of the drawn line */}
        <path id="routeTravel" d="M 80 105 H 812" fill="none" stroke="none" />

        {/* terminus branches */}
        <path d="M 800 105 C 800 165, 700 190, 636 198" fill="none"
          stroke="var(--proof)" strokeWidth="3" />
        <path d="M 800 105 C 800 60, 700 40, 636 34" fill="none"
          stroke="var(--signal)" strokeWidth="3" />

        {/* stations */}
        <g className="station st-lock">
          <circle cx="150" cy="105" r="13" className="st-ring" />
          <circle cx="150" cy="105" r="5" className="st-core" />
          <text x="150" y="146" className="map-label" textAnchor="middle">LOCK</text>
          <text x="150" y="162" className="map-sub" textAnchor="middle">vault sealed</text>
        </g>
        <g className="station st-attest">
          <circle cx="480" cy="105" r="13" className="st-ring" />
          <circle cx="480" cy="105" r="5" className="st-core" />
          <text x="480" y="146" className="map-label" textAnchor="middle">ATTEST</text>
          <text x="480" y="162" className="map-sub" textAnchor="middle">verdict published</text>
        </g>
        <g className="station st-term">
          <circle cx="800" cy="105" r="13" className="st-ring" />
          <circle cx="800" cy="105" r="5" className="st-core" />
          <text x="800" y="146" className="map-label" textAnchor="middle">TERMINUS</text>
          <text x="800" y="162" className="map-sub" textAnchor="middle">deadline</text>
        </g>

        {/* branch terminals */}
        <g className="station st-settle">
          <circle cx="612" cy="34" r="10" className="st-ring branch" />
          <circle cx="612" cy="34" r="4" className="st-core" fill="var(--signal)" />
          <text x="560" y="22" className="map-label" textAnchor="end">SETTLE</text>
          <text x="560" y="36" className="map-sub" textAnchor="end">proof consumed</text>
        </g>
        <g className="station st-refund">
          <circle cx="612" cy="198" r="10" className="st-ring branch" />
          <circle cx="612" cy="198" r="4" className="st-core" fill="var(--proof)" />
          <text x="560" y="186" className="map-label" textAnchor="end">REFUND</text>
          <text x="560" y="200" className="map-sub" textAnchor="end">deadline missed</text>
        </g>

        {/* the consist — GSAP motionPaths it along #routeMain */}
        <g className="route-train">
          <rect x="-11" y="-7" width="22" height="14" rx="2" fill="var(--signal)" />
          <rect x="-11" y="-7" width="22" height="14" rx="2" fill="none"
            stroke="var(--ink)" strokeWidth="1.4" />
          <rect x="-7" y="-4" width="5" height="5" fill="var(--sheet)" />
          <rect x="2" y="-4" width="5" height="5" fill="var(--sheet)" />
        </g>
      </svg>
    </div>
  );
}
