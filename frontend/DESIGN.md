# ProofRail — "The Ledger & the Line"

The frontend's design contract. If a change doesn't fit this document, it
doesn't ship. Consistency is the product: the UI should read like a
neoclassical paper ledger crossed with a railway timetable — warm paper,
ink, vermilion signal — never like a generic crypto dashboard.

## The thesis

Every escrow is a **consist** on a rail. The ledger is public; only keys
move trains. All visuals must serve one of three jobs: **show chain state**,
**explain the mechanism**, or **stamp a status**. If an element does none of
those, cut it.

## Tokens (`src/styles.css` `:root`)

| Token | Value | Use |
|---|---|---|
| `--shell` / `--shell-2` | `#1d1509` / `#2a1f10` | dark field around the sheet |
| `--paper` / `--sheet` / `--sheet-2` | `#f1e6cb` / `#f8f0da` / `#efe3c6` | page, cards, instrument wells |
| `--ink` | `#2c241b` | primary text, rules, primary buttons |
| `--body` / `--muted` | `#4f4433` / `#7d6f55` | prose / metadata |
| `--rule` / `--rule-soft` | `#c9b894` / `#ddd0b0` | hairlines, ledger ruling |
| `--signal` | `#b23c17` | vermilion — the ONE accent: car, stamps, links, focus |
| `--ochre` | `#8a6216` | AWAITING PROOF only |
| `--proof` | `#3a6b34` | PROOF ABOARD / REFUND branch |
| `--expired` | `#7c4a21` | REFUND DUE |
| `--error` | `#9c2f1e` | errors only |

Type: **Fraunces Variable** (display serif) · **IBM Plex Mono** (all data,
labels, stamps, ticker). Mono numerals are always `tabular-nums`.

## Primitives (reuse, don't reinvent)

- `guilloche.tsx` — animated moiré engraving field, fixed behind the sheet,
  pointer-parallax. Never place other full-bleed canvases.
- `seal.tsx` — seed-derived guilloché rosette. Every escrow/attestation gets
  one; never reuse a seed for two different objects.
- `stamp.tsx` + `scramble.tsx` — statuses are *stamps*, not colored text.
  Text inside always scrambles on change.
- `rail.tsx` — per-consist VAULT→TERMINUS track + countdown.
- `line-overview.tsx` — every consist parked on one track; cars deep-link
  to their card.
- `route-map.tsx` — the mechanism, drawn. Scroll scrubs the consist
  LOCK→ATTEST→TERMINUS; stations light as it passes.
- `barcode.tsx` — outpoint-seeded 1D stub on every consist.
- `ticker.tsx` — live chain readouts only (tip, vaulted ADA, counts).

## Motion rules (`src/motion.ts`)

- Easings: `power3.out` entrances, `expo.out`-family settles. **No bounce,
  no elastic, no springs.**
- Entrances: hero timeline once on load; `.reveal` elements fade-rise on
  scroll (`top 88%`, once). Cards self-stagger 90ms via `.consist-enter`.
- Scrubbed motion only for the route map journey. Everything else is
  triggered, not scroll-linked.
- Durations: micro 120–200ms, state changes 300–500ms, reveals 0.7–1.1s.
- `prefers-reduced-motion`: every animation has a settled static state —
  add new motion to the reduce block in `styles.css`.

## Copy voice

- Ledger/timetable register: "consist", "vault", "terminus", "signal log",
  "admit one". No emoji, no exclamation marks, no "powered by" filler.
- Explain with objects first, words second. The tagline is one sentence;
  helper text is a fragment, not a paragraph.
- Chain terms (datum, UTxO, outpoint) live inside the collapsed
  *Instrument* panel — the surface stays plain-language.

## Do / Don't

- **Do** derive visuals from chain data (hashes, deadlines, outcomes).
  Generative-but-deterministic is the house style.
- **Do** keep vermilion scarce — it marks the signal, not decoration.
- **Don't** add glassmorphism, gradients-as-decoration, glow, or dark-neon
  accents. The paper is matte; ink is flat.
- **Don't** add prose where a diagram, stamp, or ticker item would do.
- **Don't** introduce new status colors — map states to the four inks above.

## Checklist for any UI change

1. Does it use the tokens above? No new hex values without a token.
2. Is there a primitive for it already? Extend, don't fork.
3. Does it render a settled state under reduced motion?
4. Does it read correctly at 390px? (`consist-top` wraps, `.line-grid`
   legacy removed, overview labels ellipsize.)
5. Would it survive being described as "a railway timetable printed on a
   banknote"? If not, rethink.
