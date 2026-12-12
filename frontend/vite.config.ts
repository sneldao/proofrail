import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    // Mesh's Cardano-SDK dep tree uses Node streams/util/events/process —
    // polyfill them for the browser bundle.
    ...nodePolyfills({
      include: ["buffer", "stream", "util", "events", "process", "string_decoder"],
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  define: {
    // Remaining Node-global references inside pre-bundled deps.
    global: "globalThis",
  },
  resolve: {
    // proofrail-off-chain is a file: dep whose own node_modules carry a second
    // copy of the whole Mesh tree — dedupe so the bundle (and the build's
    // memory) stays single-copy.
    dedupe: [
      "proofrail-off-chain",
      "@meshsdk/common",
      "@meshsdk/core",
      "@meshsdk/core-cst",
      "@meshsdk/provider",
      "@meshsdk/transaction",
      "@meshsdk/wallet",
      "@harmoniclabs/bigint-utils",
      "@harmoniclabs/biguint",
      "@harmoniclabs/bitstream",
      "@harmoniclabs/bytestring",
      "@harmoniclabs/cbor",
      "@harmoniclabs/crypto",
      "@harmoniclabs/obj-utils",
      "@harmoniclabs/pair",
      "@harmoniclabs/plutus-data",
      "@harmoniclabs/uint8array-utils",
      "@harmoniclabs/uplc",
    ],
    alias: [
      // Mesh's Cardano-SDK wrapper imports Node's `crypto` for mnemonic/xprv
      // paths a browser wallet never takes; the shim covers the rest.
      {
        find: "crypto",
        replacement: fileURLToPath(new URL("./src/shims/node-crypto.ts", import.meta.url)),
      },
      // The polyfill plugin rewrites Node imports inside ../off-chain/dist,
      // which sits outside this package — pin its shim specifiers to absolute
      // paths so Rollup can resolve them.
      ...["buffer", "global", "process"].map((name) => ({
        find: `vite-plugin-node-polyfills/shims/${name}`,
        replacement: fileURLToPath(
          new URL(`./node_modules/vite-plugin-node-polyfills/shims/${name}/dist/index.js`, import.meta.url),
        ),
      })),
    ],
  },
  // proofrail-off-chain is consumed as built ESM from ../off-chain/dist.
  optimizeDeps: { exclude: ["proofrail-off-chain"] },
  server: {
    proxy: {
      // Koios sends no Access-Control-Allow-Origin on responses, so browsers
      // can't call it directly. The dev server proxies it same-origin; the
      // default provider in src/chain.ts points here. For deployed builds use
      // VITE_PROVIDER_URL with a CORS-enabled endpoint (Blockfrost/Demeter).
      "/koios-api": {
        target: "https://preprod.koios.rest",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/koios-api/, "/api/v1"),
      },
    },
  },
});
