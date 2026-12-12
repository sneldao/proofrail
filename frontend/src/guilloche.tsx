import { useEffect, useRef } from "react";

// Animated guilloché field: interlocking sine-line families drifting into
// moiré interference, like the engraved rosettes on a banknote slowly turning.
// Drawn in pale warm ink so it reads as engraving on the dark outer shell —
// the paper sheet sits on top with its own grain.
// Static under prefers-reduced-motion.

const INK = "228,210,172";

export function Guilloche() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let w = 0;
    let h = 0;
    let raf = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const resize = () => {
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener("resize", resize);

    const FAMILIES = 6;
    const ROW = 30;

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 0.55;

      // Field of wavy ruled lines — each family a different spatial frequency,
      // phase-drifting so the moiré slowly breathes.
      for (let f = 0; f < FAMILIES; f++) {
        const freq = 0.006 + f * 0.0035;
        const amp = 5 + f * 1.6;
        const speed = 0.00012 * (f % 2 === 0 ? 1 : -1) * (1 + f * 0.3);
        const phase = t * speed + f * 1.7;
        const alpha = 0.05 + (f === 2 ? 0.028 : 0);
        ctx.strokeStyle = `rgba(${INK},${alpha})`;
        ctx.beginPath();
        for (let y = -ROW; y < h + ROW; y += ROW) {
          const rowPhase = y * 0.011 + f * 2.3;
          ctx.moveTo(0, y);
          for (let x = 0; x <= w; x += 10) {
            ctx.lineTo(x, y + amp * Math.sin(x * freq + phase + rowPhase));
          }
        }
        ctx.stroke();
      }

      // One large rosette — a hypotrochoid seal turning very slowly, parked
      // upper-right like a banknote vignette.
      const cx = w * 0.82;
      const cy = h * 0.22;
      const R = Math.min(w, h) * 0.34;
      const rot = t * 0.00004;
      ctx.strokeStyle = `rgba(${INK},0.075)`;
      ctx.lineWidth = 0.7;
      for (let ring = 0; ring < 3; ring++) {
        const r = R * (0.55 + ring * 0.22);
        const lobes = 8 + ring * 4;
        ctx.beginPath();
        for (let i = 0; i <= 720; i++) {
          const a = (i / 720) * Math.PI * 2 + rot * (ring % 2 === 0 ? 1 : -1);
          const rr = r * (1 + 0.06 * Math.sin(lobes * a));
          const x = cx + rr * Math.cos(a);
          const y = cy + rr * Math.sin(a);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    };

    if (reduced) {
      draw(0);
    } else {
      const loop = (now: number) => {
        draw(now);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    }

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas ref={ref} className="guilloche" aria-hidden />;
}
