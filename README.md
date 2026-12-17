# ProofRail

**Proof-gated payments for grants, bounties and milestone work on
Cardano.** A sponsor locks funds that pay out only when a designated
attestor's signed verdict is consumed in the same transaction that
settles them — or refunds to the sponsor after a deadline nobody can
extend. No platform middleman, no "trust me bro" milestone approval.

Under the hood it's an escrow primitive: value locked at a script
address is released only when the attestation — itself a UTxO — is
consumed by the settlement transaction. No admin key, no upgrade path,
no operator goodwill: the proof is the authority. But the product is
the wedge, not the primitive: **grant programs, bounty platforms and
agent-work escrow are the first customers**, and the rail is what makes
their milestone payments trustless.

Built for the **Cardano DevX Hackathon** (10–13 Dec 2026) with
[`cardano-init`](https://github.com/input-output-hk/cardano-init)
(Aiken · MeshJS · Yaci DevKit) and composed with
[`contracts-library`](https://github.com/input-output-hk/contracts-library).

### Built with the DevX toolkit

| Tool | How ProofRail uses it |
|---|---|
| `cardano-init` | Project scaffold; `just build` / `just test` contract kept intact (first commit is the generated project) |
| ContractsLibrary | `authorization.is_authorized` pluggable-credential predicate for attestor auth — the same mechanism its vesting/settings/DAO contracts use |
| Aiken | `escrow` spending validator + 11 unit tests |
| MeshJS | Off-chain builders, CIP-30 wallet, Koios/Blockfrost providers |
| Yaci DevKit | Ephemeral devnet e2e inside `just test` (create → attest → settle → refund) |

Building on the official toolkit surfaced real friction — our honest field
notes for the DevX team are in [`docs/devx-notes.md`](docs/devx-notes.md).

## Why this exists

Every settlement system on Cardano today resolves through an oracle's word
or a multisig's say-so — or through a platform that takes a cut and still
decides disputes opaquely. ProofRail makes the resolution artifact itself
the settlement precondition: a grant milestone, bounty payout or agent-work
escrow can release only against a fresh, attestor-signed verdict bound to
that exact escrow — and can always be refunded if the attestor goes silent.

**The wedge:** grant programs and bounty platforms already have the
attestor (their reviewers); what they lack is a settlement rail that
pays on proof instead of promises. ProofRail is that rail — and because
it's a primitive, the same vault/attestation machinery extends to
milestone tranches, prediction-market resolution and agent escrow
networks without redesign.

**The business:** programs pay a settlement fee on released value —
enforced on-chain in v2 (`EscrowDatum.fee`, basis points of the vault's
lovelace, charged on `Settle` only; `Refund` is always fee-free),
attestors can be offered as a service for programs without their own
reviewers, and ecosystems can white-label the rail for their own
grant/bounty programs.

## Protocol in one paragraph

A sponsor locks a value bundle at the `escrow` validator with a datum
fixing the payout table, the attestor's key hash, the `subject_id` the
attestation must name, and a deadline. `Settle` requires the transaction
to consume exactly one attestor-signed UTxO whose datum matches
`(subject_id, outcome)`; the vault pays the matched beneficiary in full
and is consumed. `Refund` is permissionless after `deadline`. Full
rules, trust model and invariants: [`spec/proofrail.md`](spec/proofrail.md).

## Repository layout

| Path | Contents |
|---|---|
| `on-chain/` | Aiken validators → `blueprint/plutus.json` (CIP-57) |
| `off-chain/` | MeshJS transaction builders (`EscrowContract`) |
| `devnet/` | Yaci DevKit local chain + integration smoke test |
| `frontend/` | Vite + React dApp (CIP-30 wallet, preprod) |
| `spec/` | Human-readable protocol specification |
| `pitch/` | Hackathon pitch (PDF + source) |

### On-chain

`on-chain/validators/escrow.ak` — the `escrow` spending validator:

- `EscrowDatum { sponsor, attestor, subject_id, payouts, deadline }` —
  immutable inline datum, one script address for all escrows.
- `Settle` — validity entirely before `deadline`; attestor authorized via
  `contracts_library/authorization.is_authorized`; exactly one consumed
  input at the attestor's key address whose datum names `subject_id`;
  matched outcome pays ≥ the full vault to its beneficiary.
- `Refund` — validity entirely after `deadline`; vault returns to the
  sponsor's payment credential. Permissionless.

The project depends on `input-output-hk/contracts-library-aiken` and
reuses its pluggable-credential authorization, the same mechanism its
`linear_vesting`, `settings`, `dao` and `smart_wallet` contracts use.

### Off-chain

`off-chain/src/contract.ts` — `EscrowContract` (framework-agnostic,
browser-safe):

- `createEscrow(params, value)` — lock the vault.
- `issueAttestation({ attestorAddress, subjectId, outcome })` — publish
  the attestation UTxO (anyone may create it; only the attestor's key can
  spend it).
- `settleEscrow({ escrowUtxo, attestationUtxo, outcome, payoutAddress })` —
  builds the `Settle` transaction with the attestor declared as required
  signer; the attestor wallet co-signs.
- `refundEscrow({ escrowUtxo, refundAddress })` — builds the `Refund`
  transaction.
- `getEscrowUtxos()` / `findAttestationUtxo(...)` — chain queries.
- `off-chain/src/node.ts` — env/provider/wallet wiring (`proofrail-off-chain/node`).
- `off-chain/src/cli.ts` — `status | create | attest | settle | refund`.
- `off-chain/scripts/deploy-preprod.ts` — publishes the compiled validator
  to preprod as a reference script (Koios, no key needed).

### Frontend

`frontend/` — a Vite + React single-page app styled as a neoclassical
paper ledger crossed with a railway timetable ("the ledger & the line"):
the whole dApp sits on a warm paper sheet inside a dark engraved shell
with an animated guilloché field, set in Fraunces + IBM Plex Mono. Every
live escrow is a "consist" — a timetable entry with a generative guilloché
proof seal, a VAULT→TERMINUS track driven by the on-chain deadline, a live
countdown, telegraph-scramble status words, and published-attestation
detection — all readable without a wallet. A live ticker tape streams the
chain tip, vaulted total and consist count; statuses render as ink stamps,
each consist carries a seed-derived barcode stub, and the mechanism is a
drawn transit map whose consist you scroll LOCK → ATTEST → TERMINUS. Connect a CIP-30
wallet (Lace, Eternl, Typhon, …) to lock a vault, publish an attestation,
settle, or refund. In the demo the connected wallet acts as both sponsor and
attestor; the on-chain rules are unchanged — the attestor is simply a
designated key. The design system is documented in
[`frontend/DESIGN.md`](frontend/DESIGN.md) — read it before changing the UI.

```bash
just frontend   # installs deps, builds ../off-chain, serves on :5173
```

(or `cd frontend && npm install && npm run dev` — `predev` rebuilds the
off-chain bundle, and `blueprint/plutus.json` is committed so a fresh clone
needs no `just build` first.)

Chain data defaults to Koios through the dev server's same-origin proxy
(Koios sends no CORS headers, so browsers can't reach it directly). For a
statically deployed build set `VITE_PROVIDER_URL` to a CORS-enabled
endpoint — e.g. `https://cardano-preprod.blockfrost.io/api/v0/<projectId>`
or a Demeter key — or `VITE_PROVIDER_KIND=blockfrost` + `VITE_PROVIDER_KEY`.

## Status

| Piece | Status |
|---|---|
| Scaffold (`cardano-init`: Aiken + MeshJS + Yaci DevKit) | Done — first commit generated by `cardano-init` |
| Protocol spec | [`spec/proofrail.md`](spec/proofrail.md) |
| `escrow` validator (Aiken) + unit tests | Done — `aiken test` green |
| Off-chain builders (MeshJS) + unit tests | Done |
| Devnet e2e (create → attest → settle → refund) | Done — `just test-integration` green |
| Frontend (preprod) | Done — `frontend/`, `npm run dev` |
| Preprod deployment | Done — see table below |
| Preprod e2e (create → attest → settle → refund) | Done — `npx tsx scripts/e2e-preprod.ts`, 5 txs confirmed |

## Live demo

**Hosted:** **https://proofrail.pages.dev** — the full rail, keyless
(Cloudflare Pages + a same-origin Koios proxy in `frontend/functions/`;
redeploy with `cd frontend && npm run deploy:pages`).

The public rail is live on **preprod** with three consists covering every
lifecycle state — or run it locally with `just frontend`:

| Consist | State | Vault | Deadline |
|---|---|---|---|
| `bounty-ui-demo` | PROOF ABOARD (`approved` attestation published, tx `0d08a072…`) | 5 ADA | ~24h from seeding |
| `audit-contest-demo` | AWAITING PROOF | 2 ADA | ~48h from seeding |
| `grant-expired-demo` | REFUND DUE (deadline passed) | 3 ADA | expired |

Reads need no wallet — the rail, countdowns, stamps and attestation state
are all public chain data. Connect any CIP-30 wallet on preprod to lock a
vault, publish an attestation, settle, or refund. The seed scripts are
reproducible: `off-chain/scripts/demo-seed.ts` (escrows + attestation) and
`off-chain/scripts/attest-enterprise.ts <subjectId> [outcome]` (publish an
attestation at the attestor's enterprise address so the public view sees it).

## Judging criteria

| Criterion | Where to look |
|---|---|
| Technical execution | `on-chain/validators/escrow.ak` + 11 Aiken tests; `just test` runs the full devnet e2e; preprod e2e in the Status table |
| Innovation | Attestation-as-consumed-UTxO — spec `attestation`/`escrow` sections; atomicity is ledger-enforced, replay impossible by construction |
| Real-world use | `spec/proofrail.md` threat model + use cases; money model in `pitch/proofrail-pitch.pdf` |
| Completion | Validator deployed on preprod (addresses below), SDK + CLI + frontend + tests, live demo rail above |

## Preprod deployment

The `escrow` spending validator is deployed to **preprod** as a reference
script. There is no minting policy — the protocol issues no native tokens,
so the "policy ID" surface is just the validator's script identity:

| Item | Value |
|---|---|
| Script address (v2) | `addr_test1wryxpyy339aar3mkackl0klhva72j2tln4e85vqqeavk4agd2cc45` |
| Script hash (v2) | `c8609091897bd1c776ee2df7dbf7677ca9297f9d727a3000cf596af5` |
| Deployment tx (v2) | https://preprod.cardanoscan.io/transaction/51b1931e9b018d2797c2af70be24c761c845b80a7be6c29aefeecd8c8437a1ea |
| Script address (v1) | `addr_test1wr4fxdnghvnn6eekrnc6w2gn5v46uqw3h5str4tt4jt75ksgmwjxr` |
| Script hash (v1) | `ea933668bb273d67361cf1a72913a32bae01d1bd20b1d56bac97ea5a` |
| Deployment tx (v1) | https://preprod.cardanoscan.io/transaction/55b78b9cd90bfc68595af9231a527713135f1ddccd0a835c1cf4bb72ab94c5d7 |
| Plutus version | V3 |
| Blueprint | `blueprint/plutus.json` (CIP-57) |

v2 adds `EscrowDatum.fee: Option<FeeConfig>` — an on-chain settlement fee
in basis points of the vault's lovelace, enforced by the validator on
`Settle` (beneficiary net + fee output to `fee.recipient`) and never
charged on `Refund`. The live rail carries a settled `grant-m1-settled`
consist whose settlement paid a real 1% fee to the fee-recipient account
(tx `22b62839f00e977db81d21c88e681d42fec83920592ee7b62ad9435a6f5bc5f3`).

_Republish with `cd off-chain && MNEMONIC="…" npx tsx scripts/deploy-preprod.ts`._

## Originality & prior work

All protocol code, the specification and the documentation in this
repository were written for this project. The repository was scaffolded by
`cardano-init` (its generated layout and `.env` connection contract are
retained); the shipped gift-card example was removed and replaced by the
ProofRail protocol. `contracts-library` is used as a dependency for its
published `authorization` credential predicate — no ContractsLibrary code
was copied or modified.

## Team

- Solo entry — [@sneldao](https://github.com/sneldao) on GitHub,
  registered via the hackathon kickoff form.

## Ecosystem & sibling projects

ProofRail is the public Cardano eUTXO rail in a wider proof-gated
settlement stack — same thesis, one attestation seam `(subject_id,
outcome, evidence_hash/nonce)`, no monorepo. The full map of rails,
demand, identity and attestor supply is in
[`docs/ECOSYSTEM-STRATEGY.md`](docs/ECOSYSTEM-STRATEGY.md). The Program
Console (capital strip, milestone ledger, directory, ops desk) surfaces
it on [proofrail.pages.dev](https://proofrail.pages.dev).

## Develop

```bash
just build      # build all components (on-chain first, so the blueprint exists)
just test       # build, then run every component's tests incl. Yaci devnet e2e
just frontend   # serve the preprod dApp locally on :5173
just clean      # remove build artifacts
```

Deploy the frontend: `cd frontend && npm run deploy:pages` →
<https://proofrail.pages.dev> (Cloudflare Pages + same-origin Koios proxy).

Toolchains: `aiken` (via aikup), `just`, Node.js, `yaci-devkit`.
See [`AGENTS.md`](AGENTS.md) for the component contract.
