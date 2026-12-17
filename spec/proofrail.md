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
   the matched beneficiary in full and is consumed. Settlement is
   permissionless to *trigger* but impossible without the attestor's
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
| **Attestor** | The designated oracle/verifier. Publishes attestation UTxOs and co-signs the settlement transaction. v1: a single verification key (its hash is pinned in the datum). |
| **Beneficiaries** | Parties named in the payout table. Paid only via `Settle`. |
| **Anyone** | May trigger `Refund` after `deadline`, and may submit the `Settle` transaction once the attestor has published the attestation (the attestor's signature is still required). |

## Assets

- **Vault**: an arbitrary value bundle (lovelace + native tokens) locked at
  the `escrow` script address with an inline datum.
- **Attestation**: a UTxO locked at the attestor's key-hash payment
  credential carrying an inline datum
  `Constr(0, [Bytes(subject_id), Bytes(outcome), Int(nonce)])`. Spending it
  requires the attestor's signature — which is exactly what settlement
  needs anyway. The `nonce` field is reserved for replay-protection
  extensions; v1 ignores its value (one-time use comes from consumption).

## Validators

### `attestation` — data carrier, no validator logic

Attestations are ordinary UTxOs at the attestor's key-hash payment
credential with an inline datum. No script is needed: the escrow validator
inspects the transaction's inputs and the attestor's required signature
enforces authenticity. (A future version may move attestations behind a
script to support threshold or script-based attestors — the datum format
is unchanged.)

### `escrow` (spending validator, `on-chain/validators/escrow.ak`)

The validator is **not parameterised**: every escrow shares one script
address and all state lives in the inline datum.

Datum (inline, immutable once created):

| Field | Type | Meaning |
|---|---|---|
| `sponsor` | `Credential` | Who funded the vault; refund recipient after deadline. Only the *payment credential* is paid (stake credentials are ignored, v1). |
| `attestor` | `VerificationKeyHash` | The key allowed to attest this escrow. |
| `subject_id` | `ByteArray` | Identifier the attestation datum must name (e.g. market id, bounty id, milestone id). |
| `payouts` | `List<Payout>` | Outcome-indexed payout table: `Payout { outcome: ByteArray, beneficiary: Credential }`. Winner-take-all — the whole vault pays the single matched beneficiary. |
| `deadline` | `Int` (POSIX ms) | Settlement must be valid entirely before this; refund entirely after. |
| `fee` | `Option<FeeConfig>` | Optional on-chain settlement fee, `FeeConfig { recipient: Credential, bps: Int }` — `bps` basis points of the vault's lovelace (100 = 1%, 0–10_000). Enforced on `Settle` only; `Refund` never charges. Applies to lovelace only — native tokens always reach the beneficiary intact. |

Redeemer:

| Redeemer | Action |
|---|---|
| `Settle` (`Constr(0, [])`) | Resolve against a consumed attestation. |
| `Refund` (`Constr(1, [])`) | Return the vault to the sponsor after `deadline`. |

Rules for `Settle` — all must hold in the same transaction:

1. `tx.validity_range` is **entirely before** `deadline`
   (`interval.is_entirely_before`).
2. The attestor's credential is satisfied via
   `contracts_library/authorization.is_authorized` — for a verification-key
   attestor this means its hash appears in `tx.extra_signatories` (required
   anyway to spend the attestation UTxO; checked explicitly so the rule does
   not depend on wallet behavior).
3. The transaction consumes **exactly one** input whose payment credential
   is `VerificationKey(attestor)` and whose inline datum decodes to
   `Constr(0, [Bytes(subject_id), Bytes(outcome), Int(_)])` with
   `subject_id` equal to the escrow's. Zero or two-or-more matches fail —
   ambiguity cannot settle.
4. `outcome` matches exactly one `payouts` entry.
5. Settlement payment, shaped by `fee`:
   - `fee = None`, or `fee_lovelace = vault_lovelace * bps / 10_000` rounds to
     zero: some output pays **at least the full vault value** to the matched
     `beneficiary`'s payment credential (exact v1 behavior).
   - `fee = Some { recipient, bps }` with `fee_lovelace > 0` and
     `recipient == beneficiary`: some output pays the **full** vault to that
     credential — net and fee cannot be split into two outputs to the same
     credential (that would let a settle underpay the beneficiary).
   - `fee_lovelace > 0` and `recipient != beneficiary`: some output pays the
     `beneficiary` at least `vault` minus `fee_lovelace` in lovelace **and**
     every non-ADA asset in full, AND some output pays `recipient` at least
     `fee_lovelace` in lovelace.
   - `bps` must lie in `0..10_000`; anything else fails.
6. The escrow UTxO itself is consumed (its full value must be covered by
   outputs, so no continuation can retain it).

Rules for `Refund`:

1. `tx.validity_range` is **entirely after** `deadline`
   (`interval.is_entirely_after`).
2. Some output pays at least the full vault value to an address whose
   payment credential equals `sponsor`.
3. `fee` is ignored entirely — the sponsor always receives 100% of the
   vault. A dead or silent attestor can never earn a fee.

## Transactions

### Create

| | |
|---|---|
| Inputs | Sponsor's funding UTxOs. |
| Outputs | One UTxO at the `escrow` script address carrying the vault bundle and the inline `EscrowDatum`. |

### Attest

| | |
|---|---|
| Inputs | Publisher's funding UTxOs (anyone may create it). |
| Outputs | One small UTxO at the attestor's key address carrying the inline `AttestationDatum`. |

### Settle

| | |
|---|---|
| Inputs | The escrow UTxO; the attestation UTxO; fee inputs. |
| Signers | Attestor (spends their attestation UTxO) + the fee payer. |
| Outputs | The vault value to the matched beneficiary's payment credential — minus `fee_lovelace` in lovelace when the datum carries a settlement fee, plus a `fee_lovelace` output to `fee.recipient`; change to payer. The attestation UTxO is consumed — one attestation, one settlement. |

### Refund

| | |
|---|---|
| Inputs | The escrow UTxO; fee inputs. |
| Signers | Fee payer only — permissionless. |
| Outputs | The vault bundle to an address with the sponsor's payment credential. |

## Invariants

1. **Proof-gated release.** Vault value can leave the escrow address only
   via `Settle` (with a matching, attestor-signed attestation) or `Refund`
   (after deadline). There is no admin path, no upgrade path, no
   "attestor changed their mind" transaction.
2. **Attestation binding.** An attestation settles only escrows whose
   `subject_id` it names, and only while unexpired. The attestation UTxO
   is consumed, so it cannot be replayed; the exactly-one-match rule makes
   conflicting attestations unusable.
3. **Liveness.** Funds are never hostage: `deadline` guarantees a
   permissionless exit to the sponsor.
4. **Outcome integrity.** Payouts are a pure function of `(datum,
   attestation.outcome)`; the validator never reads off-chain state.
5. **Fee honesty.** When `fee` is set, a settle transaction cannot be
   built that underpays either the beneficiary's net or the fee
   recipient's cut — the validator checks both legs. Refunds are always
   fee-free.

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

The project depends on `input-output-hk/contracts-library-aiken` and reuses
its `authorization.is_authorized` predicate for the attestor check — the
same pluggable-credential mechanism `linear_vesting`, `settings`, `dao`
and `smart_wallet` use, so script- or threshold-based attestors can be
added later without changing the settlement rules. The escrow datum and
lifecycle deliberately mirror `vesting/linear`'s shape (credential roles,
immutable inline datum, deadline-based recovery), so the off-chain
builders, credential types and test harness transfer directly.

## Out of scope (v1)

- Optimistic/dispute-window resolution (see trust model).
- Script- or threshold-based attestors (the `attestor` field is a
  verification-key hash; `Credential`-typed roles already allow script
  beneficiaries/sponsors).
- Partial settlement, splitting, or proportional (numerator/denominator)
  payouts — v1 is winner-take-all per outcome.
- Attestation `nonce` semantics (field reserved).

## Implementation

- Validators: `on-chain/` (Aiken) — `escrow` spending validator.
- Transactions: `off-chain/` (MeshJS) — `EscrowContract` builders for
  create / attest / settle / refund.
- Compiled validators: `blueprint/plutus.json` (CIP-57 blueprint).
- Local chain tests: `devnet/` (Yaci DevKit).
