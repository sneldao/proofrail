import {
  BlockfrostProvider,
  BrowserWallet,
  type Cip30WalletApi,
  KoiosProvider,
} from "@meshsdk/core";
import type { EscrowProvider } from "proofrail-off-chain";

// Koios's free tier rejects ANY Authorization header, but Mesh's KoiosProvider
// always injects `Bearer undefined` when constructed with a base URL. Strip the
// default header so keyless reads work.
function koiosProvider(baseUrl: string): KoiosProvider {
  const p = new KoiosProvider(baseUrl);
  const ax = (p as unknown as {
    _axiosInstance?: {
      defaults: { headers: Record<string, unknown> & { common?: Record<string, unknown> } };
    };
  })._axiosInstance;
  const headers = ax?.defaults.headers;
  if (headers) {
    delete headers.Authorization;
    if (headers.common) delete headers.common.Authorization;
  }
  return p;
}

// Resolves the chain-data provider from the documented env vars. Preprod is
// the deployment target; the provider choice (Koios free tier vs a supplied
// Blockfrost/Blockfrost-compatible key) is the judge/user's credential.
export function resolveProvider(): EscrowProvider {
  const url = ((import.meta.env.VITE_PROVIDER_URL as string | undefined) ?? "").trim();
  if (url !== "") {
    // A full base URL (Blockfrost / Demeter) wins over kind+key. A leading
    // "/" means same-origin — used by the dev-server Koios proxy.
    const absolute = url.startsWith("/") ? `${window.location.origin}${url}` : url;
    return absolute.includes("koios")
      ? koiosProvider(absolute.endsWith("/") ? absolute : `${absolute}/`)
      : new BlockfrostProvider(absolute);
  }
  const kind = ((import.meta.env.VITE_PROVIDER_KIND ?? "koios") as string).toLowerCase();
  const key = ((import.meta.env.VITE_PROVIDER_KEY ?? "") as string).trim();
  if (kind === "blockfrost") {
    if (!key) {
      throw new Error(
        "VITE_PROVIDER_KIND=blockfrost needs VITE_PROVIDER_KEY (a Blockfrost project id or Demeter key)",
      );
    }
    return new BlockfrostProvider(
      `https://cardano-preprod.blockfrost.io/api/v0/${key}`,
    );
  }
  // Default: Koios via a same-origin proxy — the Vite dev proxy under
  // `npm run dev`, or the Cloudflare Pages Function at /koios-api/ on the
  // static deploy (frontend/functions/). Both need no key and no CORS.
  // For other static hosts set VITE_PROVIDER_URL to a CORS-enabled endpoint.
  return koiosProvider(`${window.location.origin}/koios-api/`);
}

export type ConnectedWallet = {
  name: string;
  /** The raw CIP-30 wallet API — what the transaction builder consumes. */
  api: Cip30WalletApi;
  address: string;
};

export async function connectWallet(): Promise<ConnectedWallet> {
  const installed = await BrowserWallet.getInstalledWallets();
  if (installed.length === 0) {
    throw new Error(
      "No Cardano wallet found. Install Lace, Eternl, Typhon or another CIP-30 wallet and reload.",
    );
  }
  const name = installed[0]!.name ?? "lace";
  const browser = await BrowserWallet.enable(name);
  const address = await browser.getChangeAddress();
  return { name, api: browser.walletInstance as Cip30WalletApi, address };
}
