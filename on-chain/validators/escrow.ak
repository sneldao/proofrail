use aiken/builtin.{un_b_data, un_constr_data}
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use aiken/interval.{is_entirely_after, is_entirely_before}
use cardano/address
use cardano/address.{Address, Credential, VerificationKey}
use cardano/assets
use cardano/assets.{Assets}
use cardano/transaction.{
  Datum, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  find_input, placeholder,
}
use contracts_library/authorization

// ProofRail escrow — attestation-gated conditional settlement.
// See spec/proofrail.md.
//
// A sponsor locks a value bundle at this script address. The vault can leave
// in exactly two ways:
//   * `Settle` — before `deadline`, when the transaction consumes exactly one
//     attestation UTxO: an output at the attestor's verification-key address
//     whose inline datum is `Constr(0, [Bytes(subject_id), Bytes(outcome),
//     Int(nonce)])` naming this escrow's `subject_id`. The matching payout
//     entry's beneficiary must receive the full vault value.
//   * `Refund` — after `deadline`, when an output pays the full vault value
//     to the sponsor's payment credential. Permissionless.
//
// The attestor's signature is what authenticates the attestation: spending
// any UTxO at their key address requires it, and `is_authorized` checks it
// explicitly. One attestation UTxO settles at most one escrow because it is
// consumed by the settlement transaction.

/// One outcome → beneficiary mapping. The whole vault pays the matched
/// beneficiary (winner-take-all per outcome).
pub type Payout {
  outcome: ByteArray,
  beneficiary: Credential,
}

/// Optional protocol settlement fee, enforced on `Settle` only (never on
/// `Refund`). `bps` is basis points of the vault's lovelace (100 = 1%,
/// max 10_000). Fee applies to lovelace only — native tokens always
/// transfer to the beneficiary intact.
pub type FeeConfig {
  recipient: Credential,
  bps: Int,
}

/// Immutable escrow state, written once at lock time.
pub type EscrowDatum {
  /// Refund recipient. Only their *payment credential* is paid; stake
  /// credentials are ignored (v1 pays bare payment credentials).
  sponsor: Credential,
  /// Verification-key hash authorized to issue attestations for this escrow.
  attestor: VerificationKeyHash,
  /// Identifier the attestation datum must name.
  subject_id: ByteArray,
  /// Outcome → beneficiary table. The attestation's `outcome` must match
  /// exactly one entry.
  payouts: List<Payout>,
  /// POSIX milliseconds. `Settle` requires a validity range entirely before
  /// this; `Refund` requires one entirely after.
  deadline: Int,
  /// Optional settlement fee charged on `Settle` only. `Refund` always
  /// returns the full vault to the sponsor — a dead attestor never earns.
  fee: Option<FeeConfig>,
}

/// Actions on an escrow UTxO.
pub type EscrowRedeemer {
  /// Resolve against a consumed attestation.
  Settle
  /// Return the vault to the sponsor after `deadline`.
  Refund
}

/// Attestation datum attached to a UTxO at the attestor's address. Encodes
/// as `Constr(0, [Bytes(subject_id), Bytes(outcome), Int(nonce)])` — the
/// shape `outcome_of_datum` expects. `nonce` is reserved for replay
/// protection extensions; v1 ignores its value.
pub type AttestationDatum {
  subject_id: ByteArray,
  outcome: ByteArray,
  nonce: Int,
}

validator escrow {
  spend(
    datum: Option<EscrowDatum>,
    redeemer: EscrowRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own_input) = find_input(tx.inputs, own_ref)
    let vault = own_input.output.value
    when redeemer is {
      Settle -> validate_settle(d, vault, tx)
      Refund -> validate_refund(d, vault, tx)
    }
  }

  else(_) {
    fail
  }
}

fn validate_settle(d: EscrowDatum, vault: Assets, tx: Transaction) -> Bool {
  let Transaction {
    inputs,
    outputs,
    validity_range,
    extra_signatories,
    withdrawals,
    ..
  } = tx

  // Settlement must be possible strictly before the deadline.
  expect is_entirely_before(validity_range, d.deadline)

  // The attestor must authorize this transaction.
  expect
    authorization.is_authorized(
      VerificationKey(d.attestor),
      extra_signatories,
      withdrawals,
    )

  // Exactly one attestation for this subject may be consumed. Collect the
  // outcome of every input sitting at the attestor's key address whose
  // inline datum names `subject_id`; anything else is ignored.
  let outcomes =
    list.filter_map(
      inputs,
      fn(input) { attestation_outcome(input, d.attestor, d.subject_id) },
    )
  expect [outcome] = outcomes

  // The outcome must map to a payout entry.
  expect Some(payout) =
    list.find(d.payouts, fn(p) { p.outcome == outcome })

  // Settlement fee: when the datum carries one, the lovelace cut is
  // enforced on-chain. Native tokens always pay the beneficiary intact.
  let beneficiary = payout.beneficiary
  when d.fee is {
    None ->
      expect
        list.any(
          outputs,
          fn(output) {
            output.address.payment_credential == beneficiary
              && covers(output.value, vault)
          },
        )
    Some(FeeConfig { recipient, bps }) -> {
      expect bps >= 0 && bps <= 10_000
      let vault_lovelace = assets.lovelace_of(vault)
      let fee_lovelace = vault_lovelace * bps / 10_000
      if fee_lovelace == 0 {
        expect
          list.any(
            outputs,
            fn(output) {
              output.address.payment_credential == beneficiary
                && covers(output.value, vault)
            },
          )
      } else if recipient == beneficiary {
        // Same credential gets the whole vault in one output — splitting
        // net + fee into separate outputs to the same credential would
        // let the settle underpay the beneficiary.
        expect
          list.any(
            outputs,
            fn(output) {
              output.address.payment_credential == beneficiary
                && covers(output.value, vault)
            },
          )
      } else {
        expect
          list.any(
            outputs,
            fn(output) {
              output.address.payment_credential == beneficiary
                && covers_minus_lovelace(output.value, vault, fee_lovelace)
            },
          )
        expect
          list.any(
            outputs,
            fn(output) {
              output.address.payment_credential == recipient
                && assets.lovelace_of(output.value) >= fee_lovelace
            },
          )
      }
    }
  }

  True
}

fn validate_refund(d: EscrowDatum, vault: Assets, tx: Transaction) -> Bool {
  expect is_entirely_after(tx.validity_range, d.deadline)

  expect
    list.any(
      tx.outputs,
      fn(output) {
        output.address.payment_credential == d.sponsor
          && covers(output.value, vault)
      },
    )

  True
}

/// If `input` is an attestation UTxO for `subject_id` issued by `attestor`,
/// return its outcome. The attestation datum encoding is
/// `Constr(0, [Bytes(subject_id), Bytes(outcome), Int(nonce)])`.
fn attestation_outcome(
  input: Input,
  attestor: VerificationKeyHash,
  subject_id: ByteArray,
) -> Option<ByteArray> {
  when input.output.address.payment_credential is {
    VerificationKey(vkh) ->
      if vkh == attestor {
        outcome_of_datum(input.output.datum, subject_id)
      } else {
        None
      }
    _ -> None
  }
}

fn outcome_of_datum(datum: Datum, subject_id: ByteArray) -> Option<ByteArray> {
  when datum is {
    InlineDatum(data) -> {
      // Malformed attestation data fails the transaction (fail-closed): the
      // `un_*` builtins halt on unexpected shapes rather than returning `None`.
      let constr = un_constr_data(data)
      when (constr.1st, constr.2nd) is {
        (0, [subject_d, outcome_d, _nonce]) ->
          if un_b_data(subject_d) == subject_id {
            Some(un_b_data(outcome_d))
          } else {
            None
          }
        _ -> None
      }
    }
    _ -> None
  }
}

/// Does `payout` contain every asset of `vault` at equal or greater quantity?
fn covers(payout: Assets, vault: Assets) -> Bool {
  list.all(
    assets.flatten(vault),
    fn((policy, name, qty)) {
      assets.quantity_of(payout, policy, name) >= qty
    },
  )
}

/// Like `covers`, but the lovelace leg may be short by up to `fee` — every
/// non-ADA asset must still be fully covered.
fn covers_minus_lovelace(payout: Assets, vault: Assets, fee: Int) -> Bool {
  assets.lovelace_of(payout) >= assets.lovelace_of(vault) - fee
    && list.all(
      assets.flatten(vault),
      fn((policy, name, qty)) {
        policy == assets.ada_policy_id
          || assets.quantity_of(payout, policy, name) >= qty
      },
    )
}

// --------------------------------- TESTS --------------------------------------

const sponsor_hash =
  #"11111111111111111111111111111111111111111111111111111111"

const attestor_hash =
  #"22222222222222222222222222222222222222222222222222222222"

const beneficiary_hash =
  #"33333333333333333333333333333333333333333333333333333333"

const other_hash =
  #"44444444444444444444444444444444444444444444444444444444"

const script_hash =
  #"55555555555555555555555555555555555555555555555555555555"

const escrow_script =
  Output {
    address: address.from_script(script_hash),
    value: assets.zero,
    datum: NoDatum,
    reference_script: None,
  }

const escrow_oref = mock_oref(0)

fn mock_oref(index: Int) -> OutputReference {
  OutputReference {
    transaction_id:
      #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: index,
  }
}

fn attestation_datum(subject: ByteArray, outcome: ByteArray) -> Datum {
  let d: Data =
    AttestationDatum {
      subject_id: subject,
      outcome: outcome,
      nonce: 0,
    }
  InlineDatum(d)
}

fn attestation_input(
  oref: OutputReference,
  vkh: ByteArray,
  subject: ByteArray,
  outcome: ByteArray,
) -> Input {
  Input {
    output_reference: oref,
    output: Output {
      address: address.from_verification_key(vkh),
      value: assets.from_lovelace(2_000_000),
      datum: attestation_datum(subject, outcome),
      reference_script: None,
    },
  }
}

fn pay_output(cred: Credential, value: Assets) -> Output {
  Output {
    address: Address {
      payment_credential: cred,
      stake_credential: None,
    },
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn test_datum() -> EscrowDatum {
  EscrowDatum {
    sponsor: VerificationKey(sponsor_hash),
    attestor: attestor_hash,
    subject_id: "bounty-1",
    payouts: [
      Payout {
        outcome: "approved",
        beneficiary: VerificationKey(beneficiary_hash),
      },
      Payout {
        outcome: "rejected",
        beneficiary: VerificationKey(other_hash),
      },
    ],
    deadline: 1_000,
    fee: None,
  }
}

fn vault_value() -> Assets {
  assets.from_lovelace(5_000_000)
    |> assets.add(
      #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "points",
      42,
    )
}

fn escrow_datum(d: EscrowDatum) -> Datum {
  let data: Data = d
  InlineDatum(data)
}

fn escrow_input(value: Assets) -> Input {
  Input {
    output_reference: escrow_oref,
    output: Output {
      ..escrow_script,
      value,
      datum: escrow_datum(test_datum()),
    },
  }
}

fn settle_tx(outcome_out: ByteArray, range_ok: Bool) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      escrow_input(vault_value()),
      attestation_input(
        mock_oref(1),
        attestor_hash,
        "bounty-1",
        "approved",
      ),
    ],
    outputs: [
      pay_output(VerificationKey(outcome_out), vault_value()),
    ],
    validity_range:
      if range_ok {
        interval.entirely_before(500)
      } else {
        interval.entirely_after(2_000)
      },
    extra_signatories: [attestor_hash],
  }
}

test settle_succeeds() {
  escrow.spend(
    Some(test_datum()),
    Settle,
    escrow_oref,
    settle_tx(beneficiary_hash, True),
  )
}

test settle_wrong_outcome_fails() fail {
  escrow.spend(
    Some(test_datum()),
    Settle,
    escrow_oref,
    settle_tx(other_hash, True),
  )
}

test settle_pays_wrong_recipient_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(beneficiary_hash, True),
      outputs: [pay_output(VerificationKey(other_hash), vault_value())],
    }
  escrow.spend(Some(test_datum()), Settle, escrow_oref, tx)
}

test settle_after_deadline_fails() fail {
  escrow.spend(
    Some(test_datum()),
    Settle,
    escrow_oref,
    settle_tx(beneficiary_hash, False),
  )
}

test settle_without_attestor_signature_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(beneficiary_hash, True),
      extra_signatories: [],
    }
  escrow.spend(Some(test_datum()), Settle, escrow_oref, tx)
}

test settle_with_two_attestations_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(beneficiary_hash, True),
      inputs: [
        escrow_input(vault_value()),
        attestation_input(
          mock_oref(1),
          attestor_hash,
          "bounty-1",
          "approved",
        ),
        attestation_input(
          mock_oref(2),
          attestor_hash,
          "bounty-1",
          "rejected",
        ),
      ],
    }
  escrow.spend(Some(test_datum()), Settle, escrow_oref, tx)
}

test settle_with_foreign_attestation_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(beneficiary_hash, True),
      inputs: [
        escrow_input(vault_value()),
        attestation_input(
          mock_oref(1),
          other_hash,
          "bounty-1",
          "approved",
        ),
      ],
      extra_signatories: [other_hash],
    }
  escrow.spend(Some(test_datum()), Settle, escrow_oref, tx)
}

test settle_underpaying_output_fails() fail {
  let tx =
    Transaction {
      ..settle_tx(beneficiary_hash, True),
      outputs: [
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(1),
        ),
      ],
    }
  escrow.spend(Some(test_datum()), Settle, escrow_oref, tx)
}

test refund_before_deadline_fails() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_input(vault_value())],
      outputs: [
        pay_output(VerificationKey(sponsor_hash), vault_value()),
      ],
      validity_range: interval.entirely_before(500),
    }
  escrow.spend(Some(test_datum()), Refund, escrow_oref, tx)
}

test refund_after_deadline_succeeds() {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_input(vault_value())],
      outputs: [
        pay_output(VerificationKey(sponsor_hash), vault_value()),
      ],
      validity_range: interval.entirely_after(2_000),
    }
  escrow.spend(Some(test_datum()), Refund, escrow_oref, tx)
}

// --- v2 settlement fee --------------------------------------------------------

const fee_hash =
  #"66666666666666666666666666666666666666666666666666666666"

fn fee_datum(bps: Int) -> EscrowDatum {
  EscrowDatum {
    ..test_datum(),
    fee: Some(FeeConfig { recipient: VerificationKey(fee_hash), bps }),
  }
}

fn fee_escrow_input(d: EscrowDatum, value: Assets) -> Input {
  Input {
    output_reference: escrow_oref,
    output: Output {
      ..escrow_script,
      value,
      datum: {
        let data: Data = d
        InlineDatum(data)
      },
    },
  }
}

fn fee_settle_tx(d: EscrowDatum, outputs: List<Output>) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      fee_escrow_input(d, vault_value()),
      attestation_input(
        mock_oref(1),
        attestor_hash,
        "bounty-1",
        "approved",
      ),
    ],
    outputs,
    validity_range: interval.entirely_before(500),
    extra_signatories: [attestor_hash],
  }
}

// 100 bps on a 5_000_000-lovelace vault (+ a native token): the beneficiary
// must receive ≥ 4_950_000 lovelace *and* the token; the fee recipient
// must receive ≥ 50_000 lovelace.
test settle_with_fee_succeeds() {
  let d = fee_datum(100)
  let fee_lovelace = 50_000
  let tx =
    fee_settle_tx(
      d,
      [
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(5_000_000 - fee_lovelace)
            |> assets.add(
              #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              "points",
              42,
            ),
        ),
        pay_output(
          VerificationKey(fee_hash),
          assets.from_lovelace(fee_lovelace),
        ),
      ],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test settle_with_fee_missing_fee_output_fails() fail {
  let d = fee_datum(100)
  let tx =
    fee_settle_tx(
      d,
      [
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(4_950_000)
            |> assets.add(
              #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              "points",
              42,
            ),
        ),
      ],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test settle_with_fee_underpaying_fee_fails() fail {
  let d = fee_datum(100)
  let tx =
    fee_settle_tx(
      d,
      [
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(4_950_000)
            |> assets.add(
              #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              "points",
              42,
            ),
        ),
        pay_output(
          VerificationKey(fee_hash),
          assets.from_lovelace(49_999),
        ),
      ],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test settle_with_fee_underpaying_beneficiary_fails() fail {
  let d = fee_datum(100)
  let tx =
    fee_settle_tx(
      d,
      [
        // beneficiary short-changed by 1 lovelace below the net
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(4_949_999)
            |> assets.add(
              #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              "points",
              42,
            ),
        ),
        pay_output(
          VerificationKey(fee_hash),
          assets.from_lovelace(50_000),
        ),
      ],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test settle_with_fee_same_recipient_underpaying_full_vault_fails() fail {
  // fee recipient == beneficiary: the whole vault must land in one output —
  // a split net+fee pair to the same credential cannot cover the vault.
  let d =
    EscrowDatum {
      ..test_datum(),
      fee: Some(
        FeeConfig { recipient: VerificationKey(beneficiary_hash), bps: 100 },
      ),
    }
  let tx =
    fee_settle_tx(
      d,
      [
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(4_950_000)
            |> assets.add(
              #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
              "points",
              42,
            ),
        ),
        pay_output(
          VerificationKey(beneficiary_hash),
          assets.from_lovelace(50_000),
        ),
      ],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test settle_with_fee_invalid_bps_fails() fail {
  let d = fee_datum(10_001)
  let tx =
    fee_settle_tx(
      d,
      [pay_output(VerificationKey(beneficiary_hash), vault_value())],
    )
  escrow.spend(Some(d), Settle, escrow_oref, tx)
}

test refund_ignores_fee_succeeds() {
  // fee configured, but Refund always returns the full vault to the sponsor
  // with zero fee output — a silent attestor never earns.
  let d = fee_datum(100)
  let tx =
    Transaction {
      ..placeholder,
      inputs: [fee_escrow_input(d, vault_value())],
      outputs: [
        pay_output(VerificationKey(sponsor_hash), vault_value()),
      ],
      validity_range: interval.entirely_after(2_000),
    }
  escrow.spend(Some(d), Refund, escrow_oref, tx)
}

test refund_pays_non_sponsor_fails() fail {
  let tx =
    Transaction {
      ..placeholder,
      inputs: [escrow_input(vault_value())],
      outputs: [
        pay_output(VerificationKey(other_hash), vault_value()),
      ],
      validity_range: interval.entirely_after(2_000),
    }
  escrow.spend(Some(test_datum()), Refund, escrow_oref, tx)
}
