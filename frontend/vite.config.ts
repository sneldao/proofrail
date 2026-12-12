import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // Mesh's Cardano-SDK wrapper imports Node's `crypto` for mnemonic/xprv
      // paths a browser wallet never takes; the shim covers the rest.
      crypto: fileURLToPath(new URL("./src/shims/node-crypto.ts", import.meta.url)),
    },
  },
  // proofrail-off-chain is consumed as built ESM from ../off-chain/dist.
  optimizeDeps: { exclude: ["proofrail-off-chain"] },
});
