# ProofRail

**Attestation-gated settlement on Cardano.** ProofRail is a conditional
escrow primitive: value locked at a script address is released only when a
designated attestor's signed attestation is consumed in the same
transaction that settles it — or refunded to the sponsor after a deadline
nobody can extend.

The eUTXO-native form of proof-gated settlement: the attestation is a
UTxO whose consumption *is* the authorization. No admin key, no upgrade
path, no operator goodwill — the proof is the authority.

Built for the **Cardano DevX Hackathon** (10–13 Dec 2026) with
[`cardano-init`](https://github.com/input-output-hk/cardano-init)
(Aiken · MeshJS · Yaci DevKit) and composed with
[`contracts-library`](https://github.com/input-output-hk/contracts-library).

## Why this exists

Every settlement system on Cardano today resolves through an oracle's word
or a multisig's say-so. ProofRail makes the resolution artifact itself the
settlement precondition: a market, bounty, grant milestone or auction pot
can pay out only against a fresh, attestor-signed verdict bound to that
exact escrow — and can always be refunded if the attestor goes silent.

The long-term direction is a Cardano settlement rail for proof-gated
markets: the same role proof-verification plays in settlement layers on
other chains, expressed natively for eUTXO — attestation-as-consumed-UTxO
rather than contract-to-contract calls.

## Protocol in one paragraph

A sponsor locks a value bundle at the `escrow` validator with a datum
fixing the payout table, the attestor's key hash, the `subject_id` the
attestation must name, and a deadline. `Settle` requires the transaction
to consume an attestor-signed UTxO whose datum matches
`(subject_id, outcome)`; the vault pays out per the matched entry and is
consumed. `Refund` is permissionless after `deadline`. Full rules, trust
model and invariants: [`spec/proofrail.md`](spec/proofrail.md).

## Status

| Piece | Status |
|---|---|
| Scaffold (`cardano-init`: Aiken + MeshJS + Yaci DevKit) | Done — `just build` / `just test` green, including devnet e2e |
| Protocol spec | [`spec/proofrail.md`](spec/proofrail.md) |
| `escrow` validator (Aiken) | In progress |
| Off-chain builders (MeshJS) | In progress |
| Frontend (preprod) | Planned |
| Preprod deployment | Planned |

The gift-card example under `on-chain/validators/giftcard.ak` is the
`cardano-init` worked example, kept as the scaffold baseline — unrelated
to the protocol above.

## Team

- _TBD — registered via the hackathon kickoff form._

## Develop

```bash
just build    # build all components (on-chain first, so the blueprint exists)
just test     # build, then run every component's tests incl. Yaci devnet e2e
just clean    # remove build artifacts
```

Toolchains: `aiken` (via aikup), `just`, Node.js, `yaci-devkit`.
See [`AGENTS.md`](AGENTS.md) for the component contract.
