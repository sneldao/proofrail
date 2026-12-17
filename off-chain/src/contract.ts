import {
  BuiltTx,
  Data,
  deserializeAddress,
  deserializeDatum,
  guard,
  IFetcher,
  ISubmitter,
  mConStr0,
  mConStr1,
  NetworkInput,
  networkConfig,
  output,
  spend,
  stringToHex,
  timeAt,
  TxBuilder,
  TxWallet,
  UTxO,
  validity,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

// Core, framework-agnostic bindings for the ProofRail escrow contract. This
// module has no Node-only dependencies (no `fs`), so it is safe to import in a
// browser frontend as well as a backend. The on-chain blueprint is bundled in
// at build time from ../blueprint/plutus.json (see scripts/bundle-blueprint.mjs),
// so the contract always knows its validators — consumers never supply them.
//
// See spec/proofrail.md for the protocol. In short: a sponsor locks a value
// bundle at the `escrow` script address under an `EscrowDatum`. Before
// `deadline`, the vault settles when the transaction also consumes exactly one
// attestation UTxO — an output at the attestor's key address carrying
// `AttestationDatum { subject_id, outcome, nonce }`. After `deadline`, anyone
// may refund the vault to the sponsor.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named; the index signatures tolerate the
 * many other fields a real plutus.json carries (preamble, redeemer, datum, …).
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The compiled escrow spending validator. */
export type EscrowValidators = {
  /** Compiled code of the `escrow` spending validator (`escrow.escrow.spend`). */
  escrow: string;
};

// Aiken prefixes validator titles with their module name, e.g.
// "escrow.escrow.spend". We match on the "<validator>.<purpose>" suffix so
// the lookup is independent of the module (file) name.
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

/** Pull the escrow validator out of a blueprint. */
export function getEscrowValidators(blueprint: Blueprint): EscrowValidators {
  return { escrow: findValidator(blueprint, "escrow.spend") };
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The escrow validators bundled at build time. Throws if none was bundled —
 * build the on-chain component and run the off-chain `just build`, or pass
 * `script` to EscrowContract.
 */
export function getBundledValidators(): EscrowValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`; or pass `validators` to EscrowContract.",
    );
  }
  return getEscrowValidators(bundledBlueprint);
}

/**
 * Where the contract reads the chain and sends transactions. Every Mesh
 * provider (BlockfrostProvider, YaciProvider, ...) is both.
 */
export type EscrowProvider = IFetcher & ISubmitter;

/**
 * A payment credential as it appears in datums: a verification-key hash or a
 * script hash, as 56-char hex (28 bytes, blake2b-224).
 */
export type CredentialInput =
  | { type: "key"; hash: string }
  | { type: "script"; hash: string };

/** One outcome → beneficiary mapping in an escrow's payout table. */
export type PayoutInput = {
  /** Outcome tag, utf-8; must match the attestation's `outcome` byte-for-byte. */
  outcome: string;
  beneficiary: CredentialInput;
};

/**
 * The immutable `EscrowDatum` written when the vault is locked.
 * See `on-chain/validators/escrow.ak` for the on-chain type.
 */
export type EscrowParams = {
  /** Refund recipient credential (payment credential only is paid). */
  sponsor: CredentialInput;
  /** Verification-key hash (hex) allowed to issue attestations. */
  attestor: string;
  /** Identifier the attestation datum must name (utf-8). */
  subjectId: string;
  /** Outcome → beneficiary table. */
  payouts: PayoutInput[];
  /** POSIX milliseconds; settle needs validity entirely before, refund after. */
  deadline: number;
  /**
   * Optional settlement fee enforced by the validator on `Settle` only.
   * `bps` is basis points of the vault's lovelace (100 = 1%, max 10_000).
   */
  fee?: FeeInput;
};

/** An on-chain settlement fee, as it appears in `EscrowDatum.fee`. */
export type FeeInput = {
  /** Credential the fee output must pay. */
  recipient: CredentialInput;
  /** Basis points of the vault's lovelace (0–10_000). */
  bps: number;
};

/**
 * The lovelace and assets to lock in an escrow, by unit (policy id + hex
 * asset name, or "lovelace"); amounts are bigint, e.g. `{ lovelace: 5_000_000n }`.
 */
export type LockValue = { lovelace?: bigint } & Record<string, bigint>;

/**
 * The attestation a sponsor/relayer asks the attestor to publish: an output at
 * the attestor's own address carrying `AttestationDatum`.
 */
export type AttestationParams = {
  /** Bech32 address whose payment credential is the attestor's key. */
  attestorAddress: string;
  subjectId: string;
  outcome: string;
  /** Reserved for replay protection; v1 ignores it on-chain. */
  nonce?: number;
  /** Lovelace to attach (default 2 ADA — above min-UTxO for the small datum). */
  lovelace?: bigint;
};

export type EscrowContractInput = {
  /**
   * Reads chain state (UTxOs, protocol parameters, cost models) and submits.
   * Give a MeshWallet the same provider object: its UTxO reads are cached for
   * 10 s, and a submit through this provider clears that cache.
   */
  provider: EscrowProvider;
  /**
   * The network transactions are built for: "preview", "preprod", "mainnet",
   * or a devnet's `customNetwork(...)`. Every address is checked against it.
   */
  network: NetworkInput;
  /**
   * The wallet that pays fees, gets the change, and signs: a MeshWallet
   * (backend) or a CIP-30 wallet API (frontend).
   */
  wallet: TxWallet;
};

// ---------------------------------------------------------------------------
// Datum encoding (off-chain → Plutus Data, "Mesh" format)
// ---------------------------------------------------------------------------
//
// Aiken encodes single-constructor records as `Constr(0, fields…)`, `ByteArray`
// as `Bytes`, `Int` as `Integer`, `List` as `List`, and `Credential` as
// `Constr(0, [Bytes])` / `Constr(1, [Bytes])` for key/script. Mesh's `Data`
// format mirrors this: `{ alternative, fields }` for constructors, arrays for
// lists, numbers/bigints for integers, and strings for bytes — with the caveat
// that a string that looks like hex is hex-decoded, so all utf-8 text fields
// are passed through `stringToHex` first (hashes are already hex and pass
// through unchanged, decoding to the same bytes).

/** utf-8 text → the hex string Mesh decodes back to those exact bytes. */
const text = (s: string) => stringToHex(s);

/** Encode a `Credential` datum field. */
export function credentialToData(cred: CredentialInput): Data {
  return cred.type === "key"
    ? { alternative: 0, fields: [cred.hash] }
    : { alternative: 1, fields: [cred.hash] };
}

/** Encode an `EscrowDatum` as inline-datum `Data`. */
export function escrowDatumToData(params: EscrowParams): Data {
  return {
    alternative: 0,
    fields: [
      credentialToData(params.sponsor),
      params.attestor,
      text(params.subjectId),
      params.payouts.map((p) => ({
        alternative: 0,
        fields: [text(p.outcome), credentialToData(p.beneficiary)],
      })),
      params.deadline,
      // Option<FeeConfig>: Some → Constr(0, [Constr(0, [cred, bps])]),
      // None → Constr(1, []), matching the Aiken `Option` encoding.
      params.fee === undefined
        ? { alternative: 1, fields: [] }
        : {
            alternative: 0,
            fields: [
              {
                alternative: 0,
                fields: [
                  credentialToData(params.fee.recipient),
                  params.fee.bps,
                ],
              },
            ],
          },
    ],
  };
}

/** Encode an `AttestationDatum` as inline-datum `Data`. */
export function attestationDatumToData(
  subjectId: string,
  outcome: string,
  nonce = 0,
): Data {
  return {
    alternative: 0,
    fields: [text(subjectId), text(outcome), nonce],
  };
}

// ---------------------------------------------------------------------------
// Datum decoding (for previews and pre-build validation)
// ---------------------------------------------------------------------------

type MeshConstr = { constructor: bigint; fields: unknown[] };
type MeshBytes = { bytes: string };
type MeshInt = { int: bigint };
type MeshList = { list: unknown[] };

const isConstr = (v: unknown): v is MeshConstr =>
  typeof v === "object" &&
  v !== null &&
  "constructor" in v &&
  "fields" in v &&
  Array.isArray((v as MeshConstr).fields);
const isBytes = (v: unknown): v is MeshBytes =>
  typeof v === "object" && v !== null && "bytes" in v;
const isInt = (v: unknown): v is MeshInt =>
  typeof v === "object" && v !== null && "int" in v;
const isList = (v: unknown): v is MeshList =>
  typeof v === "object" && v !== null && "list" in v && Array.isArray((v as MeshList).list);

export type DecodedCredential =
  | { type: "key"; hash: string }
  | { type: "script"; hash: string };

export type DecodedPayout = { outcome: string; beneficiary: DecodedCredential };

export type DecodedFee = { recipient: DecodedCredential; bps: number };

export type DecodedEscrowDatum = {
  sponsor: DecodedCredential;
  attestor: string;
  subjectId: string;
  payouts: DecodedPayout[];
  /** POSIX milliseconds. */
  deadline: number;
  /** v2 settlement fee; absent on v1 (5-field) datums and fee-free escrows. */
  fee?: DecodedFee;
};

function decodeCredential(v: unknown): DecodedCredential | undefined {
  if (!isConstr(v) || v.fields.length !== 1 || !isBytes(v.fields[0])) {
    return undefined;
  }
  const hash = v.fields[0].bytes;
  if (v.constructor === 0n) return { type: "key", hash };
  if (v.constructor === 1n) return { type: "script", hash };
  return undefined;
}

const utf8 = (hex: string) => Buffer.from(hex, "hex").toString("utf8");

/**
 * Decode the `EscrowDatum` inline datum of an escrow UTxO, or undefined when
 * the UTxO carries none or it is not the expected shape.
 */
export function decodeEscrowDatum(utxo: UTxO): DecodedEscrowDatum | undefined {
  if (utxo.output.plutusData === undefined) return undefined;
  const d = deserializeDatum<unknown>(utxo.output.plutusData);
  if (
    !isConstr(d) ||
    d.constructor !== 0n ||
    (d.fields.length !== 5 && d.fields.length !== 6)
  ) {
    return undefined;
  }
  const [sponsorD, attestorD, subjectD, payoutsD, deadlineD, feeD] = d.fields;
  const sponsor = decodeCredential(sponsorD);
  const attestor = isBytes(attestorD) ? attestorD.bytes : undefined;
  const subjectId = isBytes(subjectD) ? utf8(subjectD.bytes) : undefined;
  const deadline = isInt(deadlineD) ? Number(deadlineD.int) : undefined;
  if (!sponsor || !attestor || subjectId === undefined || deadline === undefined) {
    return undefined;
  }
  if (!isList(payoutsD)) return undefined;
  const payouts: DecodedPayout[] = [];
  for (const p of payoutsD.list) {
    if (!isConstr(p) || p.constructor !== 0n || p.fields.length !== 2) {
      return undefined;
    }
    const [outcomeD, beneficiaryD] = p.fields;
    const beneficiary = decodeCredential(beneficiaryD);
    if (!isBytes(outcomeD) || !beneficiary) return undefined;
    payouts.push({ outcome: utf8(outcomeD.bytes), beneficiary });
  }
  // v1 datums have no fee field; v2 carries Option<FeeConfig> —
  // Constr(0, [Constr(0, [cred, bps])]) for Some, Constr(1, []) for None.
  let fee: DecodedFee | undefined;
  if (feeD !== undefined) {
    if (!isConstr(feeD)) return undefined;
    if (feeD.constructor === 0n) {
      const inner = feeD.fields[0];
      if (
        !isConstr(inner) ||
        inner.fields.length !== 2 ||
        !isInt(inner.fields[1])
      ) {
        return undefined;
      }
      const recipient = decodeCredential(inner.fields[0]);
      if (!recipient) return undefined;
      fee = { recipient, bps: Number(inner.fields[1].int) };
    } else if (feeD.constructor !== 1n || feeD.fields.length !== 0) {
      return undefined;
    }
  }
  return { sponsor, attestor, subjectId, payouts, deadline, fee };
}

/**
 * The payment credential of a bech32 address: `{ type: "key", hash }` for a
 * key-locked payment part, `{ type: "script", hash }` for a script-locked
 * one, undefined for addresses without a payment credential (e.g. reward
 * addresses) or unparseable input.
 */
export function addressCredential(address: string): DecodedCredential | undefined {
  try {
    const d = deserializeAddress(address);
    if (typeof d.pubKeyHash === "string" && d.pubKeyHash.length > 0) {
      return { type: "key", hash: d.pubKeyHash };
    }
    if (typeof d.scriptHash === "string" && d.scriptHash.length > 0) {
      return { type: "script", hash: d.scriptHash };
    }
  } catch {
    // fall through
  }
  return undefined;
}

const sameCredential = (a: DecodedCredential, b: CredentialInput | DecodedCredential) =>
  a.type === b.type && a.hash === b.hash;

/** The full `Asset[]` amount of a UTxO, as the `value` input `output()` takes. */
function utxoValue(utxo: UTxO): Record<string, bigint> {
  const value: Record<string, bigint> = {};
  for (const asset of utxo.output.amount) {
    value[asset.unit] = BigInt(asset.quantity);
  }
  return value;
}

export class EscrowContract {
  private readonly provider: EscrowProvider;
  private readonly network: NetworkInput;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly escrowCompiledCode: string;

  constructor(input: EscrowContractInput) {
    this.provider = input.provider;
    this.network = input.network;
    this.wallet = input.wallet;
    // One builder builds every transaction. It reads protocol parameters and
    // cost models from the provider, and works out the scripts' execution
    // units with Mesh's local evaluator: no provider evaluation endpoint needed.
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.escrowCompiledCode = getBundledValidators().escrow;
  }

  /**
   * The script address every escrow vault sits at. The escrow validator is
   * not parameterised — all state lives in the datum — so this is a single
   * address for the whole deployment.
   */
  getEscrowAddress(): string {
    return this.builder.scriptAddress({
      code: this.escrowCompiledCode,
      version: LANGUAGE_VERSION,
    });
  }

  /**
   * Build a transaction that locks `value` at the escrow script address under
   * `params`' `EscrowDatum`. Returns the built, UNSIGNED transaction:
   * `await built.sign()` then `await built.submit()` (the wallet signs), or
   * hand `built.tx` to your own signer.
   */
  createEscrow = async (
    params: EscrowParams,
    value: LockValue,
  ): Promise<BuiltTx> => {
    return this.builder.build(
      [
        output({
          address: this.getEscrowAddress(),
          value,
          datum: { type: "inline", data: escrowDatumToData(params) },
          label: "escrow",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Build a transaction that creates the attestation UTxO: a small output at
   * `attestorAddress` carrying `AttestationDatum { subjectId, outcome, nonce }`.
   * Anyone may create it — only the attestor's signature can later spend it,
   * which is what makes the attestation authoritative. Returns the built,
   * UNSIGNED transaction.
   */
  issueAttestation = async (params: AttestationParams): Promise<BuiltTx> => {
    return this.builder.build(
      [
        output({
          address: params.attestorAddress,
          value: { lovelace: params.lovelace ?? 2_000_000n },
          datum: {
            type: "inline",
            data: attestationDatumToData(
              params.subjectId,
              params.outcome,
              params.nonce ?? 0,
            ),
          },
          label: "attestation",
        }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Find the attestation UTxO an attestor published: an output at
   * `attestorAddress` whose inline datum is `AttestationDatum` naming
   * `subjectId` with `outcome`. Returns the first match.
   */
  findAttestationUtxo = async (
    attestorAddress: string,
    subjectId: string,
    outcome: string,
  ): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchAddressUTxOs(attestorAddress);
    return utxos.find((u) => {
      if (u.output.address !== attestorAddress || u.output.plutusData === undefined) {
        return false;
      }
      const d = deserializeDatum<unknown>(u.output.plutusData);
      if (!isConstr(d) || d.constructor !== 0n || d.fields.length !== 3) {
        return false;
      }
      const [subjectD, outcomeD] = d.fields;
      return (
        isBytes(subjectD) &&
        isBytes(outcomeD) &&
        utf8(subjectD.bytes) === subjectId &&
        utf8(outcomeD.bytes) === outcome
      );
    });
  };

  /**
   * Build a `Settle` transaction: spends `escrowUtxo` and consumes
   * `attestationUtxo` in the same transaction, paying the whole vault to the
   * beneficiary mapped to `outcome` at `payoutAddress`.
   *
   * Validity is set to end just before the escrow's `deadline` (decoded from
   * the UTxO's datum), matching the validator's `is_entirely_before` check.
   *
   * `payoutAddress` must be a key/script address whose payment credential is
   * the `beneficiary` of the `outcome` entry in the escrow datum — verified
   * here so obvious mistakes fail before submission. The transaction must be
   * signed by the attestor's key as well as the payer's:
   * `await built.sign({ signers: [payerWallet, attestorWallet] })`.
   */
  settleEscrow = async (input: {
    escrowUtxo: UTxO;
    attestationUtxo: UTxO;
    outcome: string;
    payoutAddress: string;
    /**
     * Required when the escrow datum carries a fee with `bps > 0` whose
     * recipient differs from the payout beneficiary: a bech32 address whose
     * payment credential is `datum.fee.recipient`.
     */
    feeAddress?: string;
  }): Promise<BuiltTx> => {
    const { escrowUtxo, attestationUtxo, outcome, payoutAddress } = input;

    const datum = decodeEscrowDatum(escrowUtxo);
    if (datum === undefined) {
      throw new Error("escrowUtxo does not carry a decodable EscrowDatum");
    }
    if (escrowUtxo.output.address !== this.getEscrowAddress()) {
      throw new Error("escrowUtxo is not at the escrow script address");
    }
    const payout = datum.payouts.find((p) => p.outcome === outcome);
    if (payout === undefined) {
      throw new Error(`no payout entry for outcome "${outcome}"`);
    }
    const payoutCred = addressCredential(payoutAddress);
    if (payoutCred === undefined || !sameCredential(payoutCred, payout.beneficiary)) {
      throw new Error(
        `payoutAddress payment credential does not match the beneficiary of outcome "${outcome}"`,
      );
    }
    const attestationCred = addressCredential(attestationUtxo.output.address);
    if (
      attestationCred === undefined ||
      attestationCred.type !== "key" ||
      attestationCred.hash !== datum.attestor
    ) {
      throw new Error(
        "attestationUtxo is not at the attestor's key address for this escrow",
      );
    }

    // v2 settlement fee: charged on the vault's lovelace only. Native tokens
    // always move to the beneficiary intact — exactly what the validator
    // enforces with `covers_minus_lovelace`.
    const vaultValue = utxoValue(escrowUtxo);
    const vaultLovelace = vaultValue.lovelace ?? 0n;
    const feeLovelace =
      datum.fee !== undefined && datum.fee.bps > 0
        ? (vaultLovelace * BigInt(datum.fee.bps)) / 10_000n
        : 0n;
    const chargesFee =
      feeLovelace > 0n && !sameCredential(datum.fee!.recipient, payout.beneficiary);

    const outputs = [];
    if (chargesFee) {
      const feeCred =
        input.feeAddress !== undefined
          ? addressCredential(input.feeAddress)
          : undefined;
      if (
        input.feeAddress === undefined ||
        feeCred === undefined ||
        !sameCredential(feeCred, datum.fee!.recipient)
      ) {
        throw new Error(
          "this escrow charges a settlement fee: pass `feeAddress` whose " +
            "payment credential matches the datum's fee recipient",
        );
      }
      outputs.push(
        output({
          address: payoutAddress,
          value: { ...vaultValue, lovelace: vaultLovelace - feeLovelace },
          label: "payout",
        }),
        output({
          address: input.feeAddress,
          // Respect the Cardano min-UTxO floor on tiny vaults; for ≥100 ADA
          // vaults at 1%, feeLovelace is already above it.
          value: {
            lovelace: feeLovelace >= 1_000_000n ? feeLovelace : 1_000_000n,
          },
          label: "settlement-fee",
        }),
      );
    } else {
      // feeLovelace === 0 or fee recipient is the beneficiary: full vault to
      // the beneficiary (validator requires `covers` in both cases).
      outputs.push(
        output({ address: payoutAddress, value: vaultValue, label: "payout" }),
      );
    }

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: this.escrowCompiledCode, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr0([]) }, // EscrowRedeemer.Settle
          label: "escrow",
        }),
        spend.pubKey({ utxo: attestationUtxo, label: "attestation" }),
        // `extra_signatories` only carries explicit required signers — the
        // attestor's key must be declared (its signature is needed to spend
        // the attestation UTxO anyway; this also satisfies the validator's
        // `is_authorized` check).
        guard.pubKey({ keyHash: datum.attestor, label: "attestor" }),
        ...outputs,
        validity({ until: await this.settleUntil(datum.deadline) }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * The `until` bound for a `Settle` validity interval: just before the
   * deadline, but capped at the last slot of the current epoch. The validator
   * only requires *some* validity range entirely before the deadline, and a
   * shorter window is arguably better practice anyway. The cap matters on
   * Yaci DevKit: its node runs with a degenerate hard-fork history and
   * refuses transactions whose validity slots translate outside the current
   * epoch (`TimeTranslationPastHorizon`), while real networks translate any
   * slot — there the cap is simply a tighter, harmless bound.
   */
  private async settleUntil(deadline: number): Promise<number> {
    const until = deadline - 1;
    const tip = await this.provider.fetchLatestBlock?.();
    if (tip === undefined) return until;
    const slot = Number(tip.slot);
    if (!Number.isFinite(slot)) return until;
    const epochLength = networkConfig(this.network).slotConfig.epochLength;
    if (!Number.isFinite(epochLength) || epochLength <= 0) return until;
    const epochEndExclusive = (Math.floor(slot / epochLength) + 1) * epochLength;
    return Math.min(until, timeAt(this.network, epochEndExclusive - 1));
  }

  /**
   * Build a `Refund` transaction: after the deadline, pays the whole vault
   * back to `refundAddress`, whose payment credential must be the escrow
   * datum's `sponsor`. Permissionless — any payer may submit; the sponsor
   * need not sign. Validity starts just after the deadline.
   */
  refundEscrow = async (input: {
    escrowUtxo: UTxO;
    refundAddress: string;
  }): Promise<BuiltTx> => {
    const { escrowUtxo, refundAddress } = input;

    const datum = decodeEscrowDatum(escrowUtxo);
    if (datum === undefined) {
      throw new Error("escrowUtxo does not carry a decodable EscrowDatum");
    }
    const sponsorCred = addressCredential(refundAddress);
    if (sponsorCred === undefined || !sameCredential(sponsorCred, datum.sponsor)) {
      throw new Error(
        "refundAddress payment credential does not match the escrow sponsor",
      );
    }

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: this.escrowCompiledCode, version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) }, // EscrowRedeemer.Refund
          label: "escrow",
        }),
        output({
          address: refundAddress,
          value: utxoValue(escrowUtxo),
          label: "refund",
        }),
        validity({ from: datum.deadline + 1 }),
      ],
      { payer: this.wallet },
    );
  };

  /**
   * Find escrow vault UTxOs: outputs at the escrow script address carrying
   * an inline datum.
   */
  getEscrowUtxos = async (): Promise<UTxO[]> => {
    const utxos = await this.provider.fetchAddressUTxOs(this.getEscrowAddress());
    return utxos.filter((u) => u.output.plutusData !== undefined);
  };
}
