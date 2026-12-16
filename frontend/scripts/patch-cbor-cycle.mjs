#!/usr/bin/env node
// @harmoniclabs/cbor ships a circular require chain:
//   CborString/index.js -> ../Cbor/index.js -> ../SubCborRef.js -> ./CborString/index.js
// In Node the entry order happens to resolve it, but Rollup's CJS transform can
// evaluate CborString/index.js first, leaving SubCborRef's `extends CborString`
// undefined at module-eval time (blank page). Cbor_1 is only used inside two
// methods, so defer the require into them — breaks the cycle deterministically.
import { readFileSync, writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const needle = 'var Cbor_1 = require("../Cbor/index.js");';

function* walk(dir) {
  for (const e of execSync(`find "${dir}" -path "*/@harmoniclabs/cbor/dist/CborString/index.js" -type f`, { encoding: "utf8" }).trim().split("\n")) {
    if (e) yield e;
  }
}

let patched = 0;
for (const file of walk(join(root, "node_modules"))) {
  const src = readFileSync(file, "utf8");
  if (!src.includes(needle)) continue;
  if (src.includes("Cbor_1.Cbor.encode(jsonCbor)") && src.includes('require("../Cbor/index.js").Cbor.encode')) continue;
  const out = src
    .replace(needle, "")
    .replace("return Cbor_1.Cbor.encode(jsonCbor);", 'return require("../Cbor/index.js").Cbor.encode(jsonCbor);')
    .replace("return Cbor_1.Cbor.parse(this);", 'return require("../Cbor/index.js").Cbor.parse(this);');
  writeFileSync(file, out);
  patched++;
  console.log("patched", file);
}
console.log(patched ? `patched ${patched} file(s)` : "nothing to patch");
