// Deterministic 1D barcode seeded from any string — every consist gets a
// unique stub pattern derived from its outpoint, like the barcode on a
// real ticket. Pure SVG, no deps.

function lcg(seed: string) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    return h;
  };
}

export function Barcode({ seed, className }: { seed: string; className?: string }) {
  const rnd = lcg(seed);
  const bars: { x: number; w: number }[] = [];
  let x = 0;
  for (let i = 0; i < 42; i++) {
    const w = 1 + (rnd() % 3);
    bars.push({ x, w });
    x += w + 1 + (rnd() % 2);
  }
  return (
    <svg className={className} viewBox={`0 0 ${x} 22`} preserveAspectRatio="none"
      aria-hidden>
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={22} fill="var(--ink)" />
      ))}
    </svg>
  );
}
