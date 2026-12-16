import {
  deserializeDatum,
  pubKeyAddress,
  serializeAddressObj,
  TxBuilder,
  type UTxO,
} from "@meshsdk/core";
import {
  decodeEscrowDatum,
  getBundledValidators,
  LANGUAGE_VERSION,
  type DecodedEscrowDatum,
  type EscrowProvider,
} from "proofrail-off-chain";
import {
  parseKoiosHistoryTxs,
  type ClosedEscrow,
} from "./program-data";

export type { ClosedEscrow };

// Public, wallet-free reads of the rail: the escrow script address, every
// live vault UTxO with its decoded datum and lock time, and which attestation
// outcomes are currently published for a subject. The rail is a public
// ledger view — only signing needs a wallet.

export const PREPROD_NETWORK_ID = 0;

export function escrowScriptAddress(provider: EscrowProvider): string {
  return new TxBuilder({ network: "preprod", provider }).scriptAddress({
    code: getBundledValidators().escrow,
    version: LANGUAGE_VERSION,
  });
}

export type PublicEscrow = {
  utxo: UTxO;
  datum: DecodedEscrowDatum;
  /** POSIX ms the vault was locked (tx block time), if the indexer reports it. */
  lockedAt: number;
};

export async function loadEscrows(provider: EscrowProvider): Promise<PublicEscrow[]> {
  const address = escrowScriptAddress(provider);
  const utxos = await provider.fetchAddressUTxOs(address);
  const rows = utxos
    .map((utxo) => ({ utxo, datum: decodeEscrowDatum(utxo), lockedAt: 0 }))
    .filter((r): r is { utxo: UTxO; datum: DecodedEscrowDatum; lockedAt: number } => r.datum !== undefined);

  await Promise.all(
    rows.map(async (r) => {
      try {
        const tx = await provider.fetchTxInfo(r.utxo.input.txHash);
        // Koios' tx_info omits block time; the block record carries it.
        const block = tx.block ? await provider.fetchBlockInfo(tx.block) : undefined;
        r.lockedAt = (block?.time ?? 0) * 1000;
      } catch {
        /* leave lockedAt at 0 — the rail falls back to deadline-only */
      }
    }),
  );
  return rows;
}

// --- attestation detection -------------------------------------------------

type MeshConstr = { constructor: bigint; fields: unknown[] };
type MeshBytes = { bytes: string };

const isConstr = (v: unknown): v is MeshConstr =>
  typeof v === "object" && v !== null && "constructor" in v && "fields" in v;
const isBytes = (v: unknown): v is MeshBytes =>
  typeof v === "object" && v !== null && "bytes" in v;

const utf8 = (hex: string) => {
  try {
    return new TextDecoder().decode(Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16))));
  } catch {
    return "";
  }
};

/** Decode an `AttestationDatum` output's inline datum → {subjectId, outcome}. */
export function decodeAttestationDatum(utxo: UTxO): { subjectId: string; outcome: string } | undefined {
  if (utxo.output.plutusData === undefined) return undefined;
  const d = deserializeDatum<unknown>(utxo.output.plutusData);
  if (!isConstr(d) || d.constructor !== 0n || d.fields.length !== 3) return undefined;
  const [subject, outcome] = d.fields;
  if (!isBytes(subject) || !isBytes(outcome)) return undefined;
  return { subjectId: utf8(subject.bytes), outcome: utf8(outcome.bytes) };
}

/**
 * Outcomes currently attested for `subjectId`. Attestation UTxOs live at the
 * attestor's address; we check the enterprise address derived from the
 * attestor key hash plus any caller-supplied addresses (e.g. the connected
 * wallet's base address).
 */
export async function attestedOutcomes(
  provider: EscrowProvider,
  datum: DecodedEscrowDatum,
  /** Extra addresses to scan (e.g. the connected wallet's base address). */
  extraAddresses: string[] = [],
): Promise<Set<string>> {
  const out = new Set<string>();
  const addresses = [
    serializeAddressObj(pubKeyAddress(datum.attestor), PREPROD_NETWORK_ID),
    ...extraAddresses,
  ];
  await Promise.all(
    addresses.map(async (address) => {
      try {
        const utxos = await provider.fetchAddressUTxOs(address);
        for (const u of utxos) {
          const d = decodeAttestationDatum(u);
          if (d && d.subjectId === datum.subjectId) out.add(d.outcome);
        }
      } catch {
        /* indexer hiccup — treat as no attestations rather than failing the view */
      }
    }),
  );
  return out;
}

export function utxoLabel(utxo: UTxO): string {
  return `${utxo.input.txHash.slice(0, 12)}…#${utxo.input.outputIndex}`;
}

// --- chain history (settled/refunded vaults) ---------------------------------
//
// Live rail reads go through the provider abstraction; history needs raw
// tx_info with inputs + scripts, which only the Koios path can give us
// cheaply. On a Blockfrost provider the history simply degrades to none.

export function resolveKoiosBaseUrl(): string | null {
  const url = ((import.meta.env.VITE_PROVIDER_URL as string | undefined) ?? "").trim();
  if (url !== "") {
    const absolute = url.startsWith("/") ? `${window.location.origin}${url}` : url;
    if (!absolute.includes("koios")) return null;
    return absolute.endsWith("/") ? absolute : `${absolute}/`;
  }
  const kind = ((import.meta.env.VITE_PROVIDER_KIND ?? "koios") as string).toLowerCase();
  if (kind === "blockfrost") return null;
  return `${window.location.origin}/koios-api/`;
}

export async function loadEscrowHistory(scriptAddress: string): Promise<ClosedEscrow[]> {
  try {
    const base = resolveKoiosBaseUrl();
    if (!base) return [];
    const txRes = await fetch(`${base}address_txs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ _addresses: [scriptAddress] }),
    });
    if (!txRes.ok) return [];
    const list: unknown = await txRes.json();
    const hashes = (Array.isArray(list) ? list : [])
      .map((t) =>
        typeof t === "string"
          ? t
          : typeof t === "object" && t !== null && typeof (t as { tx_hash?: unknown }).tx_hash === "string"
            ? (t as { tx_hash: string }).tx_hash
            : undefined,
      )
      .filter((h): h is string => !!h)
      .slice(0, 50);
    if (hashes.length === 0) return [];

    const infoRes = await fetch(`${base}tx_info`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ _tx_hashes: hashes, _inputs: true, _scripts: true }),
    });
    if (!infoRes.ok) return [];
    const txs: unknown = await infoRes.json();
    return parseKoiosHistoryTxs(Array.isArray(txs) ? txs : [], scriptAddress);
  } catch {
    return [];
  }
}
