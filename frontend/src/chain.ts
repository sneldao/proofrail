import {
  BlockfrostProvider,
  BrowserWallet,
  type Cip30WalletApi,
  KoiosProvider,
} from "@meshsdk/core";
import type { EscrowProvider } from "proofrail-off-chain";

// Resolves the chain-data provider from the documented env vars. Preprod is
// the deployment target; the provider choice (Koios free tier vs a supplied
// Blockfrost/Blockfrost-compatible key) is the judge/user's credential.
export function resolveProvider(): EscrowProvider {
  const url = (import.meta.env.VITE_PROVIDER_URL as string | undefined) ?? "";
  if (url.trim() !== "") {
    // A full base URL (Blockfrost / Demeter / Koios) wins over kind+key.
    return url.includes("koios")
      ? new KoiosProvider(url)
      : new BlockfrostProvider(url);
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
  // Koios: free tier needs no token; a supplied token raises rate limits.
  return key ? new KoiosProvider("preprod", key) : new KoiosProvider("preprod");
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
