# ProofRail — attestation-gated conditional escrow

> Specification for the ProofRail protocol: a settlement primitive where
> escrowed value is released only when a designated attestor's signed
> attestation is consumed in the same transaction that settles the escrow.

## Overview

ProofRail is a **conditional escrow** for Cardano. A sponsor locks a bundle
of assets at a script address together with a settlement datum describing:

- who may be paid (the payout table),
- which attestor is authorized to resolve the escrow,
- which subject the attestation must refer to,
- and a deadline after which anyone may trigger a refund.

The escrow can leave its UTxO in exactly two ways:

1. **`Settle`** — the attestor co-signs a transaction that consumes a fresh
   attestation UTxO naming this escrow and a valid outcome. The vault pays
   out according to the outcome's payout entry and is consumed. Settlement
   is permissionless to *trigger* but impossible without the attestor's
   signature and a correctly-formed attestation — the proof is the
   authority, not an operator's say-so.
2. **`Refund`** — after `deadline`, anyone may consume the vault and return
   the remaining assets to the sponsor. A dead or silent attestor can never
   hold funds hostage.

This is the eUTXO-native form of proof-gated settlement: instead of a
contract calling an oracle program, the attestation is a UTxO whose
consumption *is* the authorization. It maps directly onto bounty payouts,
prediction-market resolution, milestone-based grants, and auction
proceeds — anywhere value should move only against a verifiable verdict.

## Actors

| Actor      | Role |
|------------|------|
| **Sponsor** | Creates the escrow: funds the vault and fixes the datum (payout table, attestor, subject, deadline). Cannot touch the funds before settlement or deadline. |
| **Attestor** | The designated oracle/verifier. Issues attestation UTxOs and co-signs the settlement transaction. Identified by a `Credential` (public key key-hash for v1). |
| **Beneficiary(s)** | Parties named in the payout table. Paid only via `Settle`. |
| **Anyone** | May trigger `Refund` after `deadline`, and may submit the `Settle` transaction once the attestor has issued the attestation (the attestor's signature is still required). |

## Assets

- **Vault**: an arbitrary value bundle (lovelace + native tokens) locked at
  the `escrow` script address with an inline datum.
- **Attestation**: a UTxO locked at the attestor's payment credential
  (their key-hash address) carrying an inline datum
  `{ subject_id, outcome, nonce }`. Spending it requires the attestor's
  signature — which is exactly what settlement needs anyway.

## Validators

### `attestation` — data carrier, no validator logic

Attestations are ordinary UTxOs at the attestor's key-hash payment
credential with an inline datum. No script is needed: the escrow validator
inspects the transaction's inputs and the attestor's required signature
enforces authenticity. (A future version may move attestations behind a
script to support threshold or script-based attestors — the datum format
is unchanged.)

### `escrow` (spending validator)

Parameters:
- `attestor: ByteArray` — the attestor's verification-key hash (payment
  credential) authorized to resolve this escrow class.

Datum (inline, immutable once created):

| Field | Type | Meaning |
|---|---|---|
| `sponsor` | `Credential` | Who funded the vault; refund recipient after deadline. |
| `subject_id` | `ByteArray` | Identifier the attestation must name (e.g. market id, bounty id, milestone id). |
| `attestor` | `ByteArray` | Verification-key hash allowed to attest (mirrors the parameter; pinned per-escrow so one attestor script serves many escrows). |
| `payouts` | list of `(outcome_tag, Credential, numerator, denominator)` | Outcome-indexed payout table. `outcome_tag` is a `ByteArray`; share is `numerator/denominator` of the vault (must sum to 1 across entries). |
| `deadline` | POSIX ms | After this, `Refund` is allowed. |

Redeemer:

| Redeemer | Action |
|---|---|
| `Settle` | Resolve against a consumed attestation. |
| `Refund` | Return the vault to the sponsor after `deadline`. |

Rules for `Settle` — all must hold in the same transaction:

1. The transaction consumes an input UTxO whose payment credential equals
   the datum's `attestor` and whose inline datum decodes to
   `{ subject_id, outcome, _ }` with `subject_id` equal to the escrow's
   `subject_id`.
2. `outcome` matches exactly one `payouts` entry.
3. The attestor's verification-key hash appears in `tx.extra_signatories`
   (required anyway to spend their UTxO — checked explicitly so the rule
   does not depend on wallet behavior).
4. `valid_range.lower_bound` is strictly before `deadline` (no settlement
   after expiry; refund path takes over).
5. Outputs pay each beneficiary `floor(vault_value * numerator / denominator)`
   per asset, with the remainder going to a designated fee/remainder
   credential or back to the sponsor — remainder handling is fixed per
   asset and documented in the off-chain builder.
6. The escrow UTxO itself is consumed (no continuation output at the
   escrow address).

Rules for `Refund`:

1. `valid_range.lower_bound >= deadline`.
2. The entire vault value is paid to `sponsor`; no other escrow output
   remains.

## Transactions

### Create

| | |
|---|---|
| Inputs | Sponsor's funding UTxOs. |
| Outputs | One UTxO at the `escrow` script address carrying the vault bundle and the inline datum above. |

### Settle

| | |
|---|---|
| Inputs | The escrow UTxO; the attestor's attestation UTxO; fee. |
| Signers | Attestor (spends their attestation UTxO). |
| Outputs | Payouts per the matched `(outcome, beneficiary, share)` entry; change to sponsor; attestation output consumed (or returned to attestor minus the consumed datum — v1 consumes it: one attestation, one settlement). |

### Refund

| | |
|---|---|
| Inputs | The escrow UTxO; fee. |
| Signers | None beyond the usual fee payer. |
| Outputs | The vault bundle to `sponsor`. |

## Invariants

1. **Proof-gated release.** Vault value can leave the escrow address only
   via `Settle` (with a matching, attestor-signed attestation) or `Refund`
   (after deadline). There is no admin path, no upgrade path, no
   "attestor changed their mind" transaction.
2. **Attestation binding.** An attestation settles only escrows whose
   `subject_id` it names, and only while unexpired. The attestation UTxO
   is consumed, so it cannot be replayed.
3. **Liveness.** Funds are never hostage: `deadline` guarantees a
   permissionless exit to the sponsor.
4. **Outcome integrity.** Payouts are a pure function of `(datum,
   attestation.outcome)`; the validator never reads off-chain state.

## Trust model (stated plainly)

v1 trusts the attestor to issue honest attestations — the same trust
boundary as an operator-key oracle. What the escrow *does* guarantee is
that no one else can settle, that a settlement cannot be forged or
replayed, that the attestor's authorization is per-transaction, and that
funds always have a deadline exit. The roadmap item is an optimistic
variant: attestor posts the outcome with a bond and a challenge window;
anyone may dispute with counter-evidence before `deadline`, converting
the attestor from trusted oracle to bonded proposer.

## Composition with ContractsLibrary

The escrow datum and lifecycle deliberately mirror
`contracts-library`'s `vesting/linear` shape (credential roles, immutable
inline datum, deadline-based recovery), so the off-chain builders,
credential types and test harness transfer directly. `smart_wallet` /
`dao` credentials can fill the `sponsor`, `attestor` or beneficiary
roles without validator changes.

## Out of scope (v1)

- Optimistic/dispute-window resolution (see trust model).
- Script- or threshold-based attestors (datum format reserved).
- Partial settlement or escrow splitting.
- The gift-card example shipped by `cardano-init` remains in the repo as
  the scaffold baseline; it is unrelated to this protocol.

## Implementation

- Validators: `on-chain/` (Aiken).
- Transactions: `off-chain/` (MeshJS).
- Compiled validators: `blueprint/plutus.json` (CIP-57 blueprint).
- Local chain tests: `devnet/` (Yaci DevKit).
