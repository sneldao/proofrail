import { Buffer } from "buffer";

// Browser stand-in for the Node `crypto` module. The Mesh packages import it
// for mnemonic/xprv derivation paths the dApp never calls (the wallet is a
// CIP-30 browser wallet). Randomness is backed by WebCrypto so the few call
// sites that do run — e.g. mock hashes in provider helpers — still work.

const subtle = globalThis.crypto;

export function randomBytes(size: number): Buffer {
  const out = new Uint8Array(size);
  subtle.getRandomValues(out);
  return Buffer.from(out);
}

export function randomFillSync(buf: Uint8Array): Uint8Array {
  subtle.getRandomValues(buf);
  return buf;
}

export function pbkdf2Sync(): never {
  throw new Error("pbkdf2Sync is unavailable in the browser build");
}

export function createHash(): never {
  throw new Error("createHash is unavailable in the browser build");
}

export default {
  randomBytes,
  randomFillSync,
  pbkdf2Sync,
  createHash,
  getRandomValues: subtle.getRandomValues.bind(subtle),
  subtle: subtle.subtle,
  randomUUID: subtle.randomUUID?.bind(subtle),
};
