# Proof-Gated Settlement Stack — Ecosystem Strategy

A family of small, focused projects that share **one thesis** and **one
attestation seam** — deliberately *not* one monorepo.

## The thesis

> Value moves only against a verified proof.

Every project in the stack implements the same primitive on a different
rail or for a different actor: a settlement that is conditional on a
verdict, where the verdict artifact itself is what unlocks the funds —
not an oracle's word, not a multisig's goodwill, not an operator's
discretion.

## The seam

```
                 ┌──────────────────────────────────────────┐
                 │        attestation payload (one ABI)      │
                 │                                          │
                 │   ( subject_id, outcome,                  │
                 │     evidence_hash / nonce )               │
                 └───────────────────┬──────────────────────┘
                                     │
        ┌──────────────┬─────────────┼─────────────┬──────────────┐
        ▼              ▼             ▼             ▼              ▼
   Cardano eUTXO   Canton / 0G   Stellar      Stellar + ZK    demand-side
   ProofRail       Weft          Soroban      Noir (Dallas)   allocation
                   (institutional Stoppage                    routing
                   settlement)                                 (PledgeBond)
```

One payload shape — `(subject_id, outcome, evidence_hash/nonce)` — is
the whole interface. An attestor emits it; a rail consumes it as its
settlement precondition. Because the seam is a *payload*, not shared
code, the projects never need to merge.

## Why not a monorepo

- **Different chains, different models.** ProofRail is Cardano eUTXO
  (attestation-as-consumed-UTxO), Weft settles on Canton and demos on
  0G EVM, Stoppage and Dallas live on Stellar Soroban. Chains, validity
  models, tooling and deploy targets share almost nothing technically.
- **Different privacy/compliance surfaces.** Weft's institutional
  post-award rail sits beside grant-management systems (Fluxx, Foundant,
  AmpliFund, Salesforce) with GMS writeback and private Canton
  settlement; Dallas adds Noir UltraHonk ZK for sealed benchmarks;
  ProofRail is a fully public, permissionless rail. Merging them would
  blur the compliance story each one sells.
- **Distinct provenance.** Each repo keeps its own history, spec,
  license surface and deploy artifact — reviewers, auditors and buyers
  can read one project without inheriting ten.

So the strategy is **consolidation of thesis, not of code**: one
attestation seam, one canonical job per project, zero overlap.

## The four layers

### 1. Settlement rails — where value moves on proof

| Project | Chain | Role |
|---|---|---|
| **ProofRail** (`products/proofrail`) | Cardano eUTXO · [proofrail.pages.dev](https://proofrail.pages.dev) | Canonical *public* settlement rail. Attestation-as-consumed-UTxO conditional escrow; permissionless deadline refunds. Adopts the operator-console model (capital flow, milestone explorer, builder record, verifier roster) proven on Weft. |
| **Weft** (`products/weft`) | Canton + 0G EVM · [weft.persidian.com](https://weft.persidian.com) | Institutional post-award grant verification and private Canton settlement — GMS writeback beside Fluxx, Foundant, AmpliFund, Salesforce. `WeftMilestone.sol` on 0G Testnet retained as the EVM demo rail. Its operator console is the UX blueprint ProofRail ports. |
| **Stoppage** (`products/stoppage`) | Stellar Soroban | Oracle-agnostic CPI proof-verification settlement primitive. |
| **Dallas** (`products/dallas`) | Stellar Soroban + Noir UltraHonk ZK | Privacy-preserving ZK-conditional escrow for proprietary agent benchmarks. |

### 2. Demand layer — who funds the vaults

| Project | Role |
|---|---|
| **PledgeBond** (`products/pledgebond`) | Sponsor-first hackathon & grant cohort payout routing + prize receivable liquidity. First design-partner wedge for ProofRail. |
| **Cognivern** (`products/cognivern`) | Economic control plane for agentic work — mandates, capital allocation, audit. Demand source for agent-work escrow. |

### 3. Identity & authorization — who may attest

| Project | Role |
|---|---|
| **Ligis** (`products/ligis`) | On-chain agent ID + EIP-712 capability credentials — the "who is authorized to attest" layer across rails. |

### 4. Evidence & attestor supply — who produces verdicts

| Project | Role |
|---|---|
| **Weft deterministic verifier daemon** | Evidence checklists (GitHub, deployment, usage, institutional checklists) → signed receipts. Can emit a Cardano `AttestationDatum` UTxO via ProofRail's off-chain SDK/CLI. |
| **Tributary** (`products/tributary`) | Verified trunk merges. |
| **AeroLoop** (`products/aeroloop`) | Audited air-quality calibrations. |
| **Vickrey** (`products/vickrey`) | Ed25519 sealed field records. |
| **Bothy** (`products/bothy`) | Cited supply-chain impact briefs. |
| **Doorknock** (`products/doorknock`) | Source-traced research briefs. |

## Interface seam — one payload, four rails

The attestation `(subject_id, outcome, evidence_hash/nonce)` routes to
whichever rail the program settles on — no codebase merges required:

| Producer | Payload | Rail | Consumption |
|---|---|---|---|
| Weft verifier daemon / any attestor | `subject_id + outcome` | Cardano (ProofRail) | `AttestationDatum` UTxO at the attestor's key address; the `Settle` tx must *consume* it, atomicity enforced by the ledger |
| Weft verifier daemon | `subject_id + verdict + evidenceRoot` | 0G EVM (Weft demo) / Canton | `submitVerdict` quorum (2-of-3) or Canton settlement rail |
| Any CPI oracle feed | `subject_id + outcome` | Stellar Soroban (Stoppage) | Proof-verification primitive gates release |
| Benchmark judge + Noir proof | `subject_id + outcome (sealed)` | Stellar + ZK (Dallas) | UltraHonk proof verifies condition without revealing it |

## Division of ownership

| Project | Canonical job | Explicitly does NOT |
|---|---|---|
| ProofRail | Public proof-gated settlement on Cardano | Institutional privacy, EVM |
| Weft | Institutional post-award verification + private settlement; evidence daemon | Public eUTXO rail (delegates to ProofRail) |
| Stoppage | Oracle-agnostic CPI settlement on Stellar | Verdict production |
| Dallas | ZK-conditional escrow on Stellar | Public-plaintext settlement |
| PledgeBond | Demand-side payout routing & liquidity | Settlement |
| Cognivern | Capital mandates & allocation for agent work | Settlement |
| Ligis | Agent identity & capability credentials | Settlement or evidence |
| Tributary / AeroLoop / Vickrey / Bothy / Doorknock | Verdict/evidence supply in their domains | Settlement |
