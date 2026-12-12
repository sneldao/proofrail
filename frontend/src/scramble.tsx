import { useEffect, useRef, useState } from "react";

// Character-scramble reveal: text resolves left-to-right through a glyph
// pool, like a decoder locking onto a signal. Used for status words so a
// state change reads as *verification*, not just a colour swap.

const GLYPHS = "!<>-_/[]{}=+*^?#·:;";

export function ScrambleText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const [out, setOut] = useState(text);
  const shown = useRef(text);

  useEffect(() => {
    if (shown.current === text) return;
    const from = shown.current;
    shown.current = text;
    const total = 16;
    let frame = 0;
    const iv = window.setInterval(() => {
      frame += 1;
      const settled = Math.floor((frame / total) * text.length);
      setOut(
        text
          .split("")
          .map((c, i) => {
            if (c === " ") return " ";
            if (i < settled) return c;
            // carry over characters still settling from the previous word
            const prev = from[i];
            if (prev && prev !== " " && Math.random() < 0.4) return prev;
            return GLYPHS[Math.floor(Math.random() * GLYPHS.length)];
          })
          .join(""),
      );
      if (frame >= total) {
        window.clearInterval(iv);
        setOut(text);
      }
    }, 34);
    return () => window.clearInterval(iv);
  }, [text]);

  return <span className={className}>{out}</span>;
}
