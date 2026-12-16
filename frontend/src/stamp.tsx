import { ScrambleText } from "./scramble";

// A status rendered as an ink stamp — double-ruled border, slight rotation,
// multiply blend so it sits *in* the paper rather than on it.

export type StampState = "open" | "proof" | "expired" | "settled" | "refunded";

export function Stamp({ text, state }: { text: string; state: StampState }) {
  return (
    <span className={`stamp stamp-${state}`}>
      <span className="stamp-inner" key={state}>
        <ScrambleText text={text} />
      </span>
    </span>
  );
}
