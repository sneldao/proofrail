// Deterministic generative seal: a guilloché-style rosette seeded by any
// string, so every escrow and attestation gets a unique, stable visual
// identity — the "wax seal" of the rail. Same seed always renders the same
// seal; different seeds diverge immediately.

function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const polar = (cx: number, cy: number, r: number, deg: number) => {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)] as const;
};

export function Seal({
  seed,
  size = 64,
  tone = "var(--signal)",
}: {
  seed: string;
  size?: number;
  tone?: string;
}) {
  const rnd = mulberry32(hashSeed(seed));
  const cx = 50;
  const cy = 50;

  const tickCount = 18 + Math.floor(rnd() * 14);
  const petalCount = 5 + Math.floor(rnd() * 5);
  const petalRot = rnd() * 360;
  const arcCount = 2 + Math.floor(rnd() * 3);
  const arcs = Array.from({ length: arcCount }, () => ({
    r: 30 + rnd() * 14,
    a0: rnd() * 360,
    span: 40 + rnd() * 120,
    w: 0.6 + rnd() * 1.6,
  }));

  const ticks = Array.from({ length: tickCount }, (_, i) => {
    const a = (360 / tickCount) * i + rnd() * 4;
    const long = i % 3 === 0;
    const [x1, y1] = polar(cx, cy, long ? 44 : 47, a);
    const [x2, y2] = polar(cx, cy, 49, a);
    return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={tone} strokeWidth={long ? 1 : 0.5} opacity={long ? 0.9 : 0.45} />;
  });

  const petals = Array.from({ length: petalCount }, (_, i) => {
    const a = petalRot + (360 / petalCount) * i;
    const [x, y] = polar(cx, cy, 34, a);
    return (
      <ellipse
        key={i}
        cx={x}
        cy={y}
        rx={4.5 + rnd() * 3}
        ry={9 + rnd() * 5}
        transform={`rotate(${a + 90} ${x} ${y})`}
        fill="none"
        stroke={tone}
        strokeWidth={0.8}
        opacity={0.85}
      />
    );
  });

  const arcPaths = arcs.map((arc, i) => {
    const [sx, sy] = polar(cx, cy, arc.r, arc.a0);
    const [ex, ey] = polar(cx, cy, arc.r, arc.a0 + arc.span);
    return (
      <path
        key={i}
        d={`M ${sx} ${sy} A ${arc.r} ${arc.r} 0 ${arc.span > 180 ? 1 : 0} 1 ${ex} ${ey}`}
        fill="none"
        stroke={tone}
        strokeWidth={arc.w}
        opacity={0.7}
      />
    );
  });

  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className="seal" aria-hidden>
      <circle cx={cx} cy={cy} r={49} fill="none" stroke={tone} strokeWidth={1} opacity={0.8} />
      <circle cx={cx} cy={cy} r={45.5} fill="none" stroke={tone} strokeWidth={0.4} opacity={0.4} />
      {ticks}
      {petals}
      {arcPaths}
      <circle cx={cx} cy={cy} r={7} fill="none" stroke={tone} strokeWidth={1} />
      <circle cx={cx} cy={cy} r={2.4} fill={tone} />
    </svg>
  );
}
