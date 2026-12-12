// Browser globals Mesh's dependency tree expects from Node. Imported first in
// main.tsx so it evaluates before any Mesh module. index.html seeds `process`
// even earlier for the dep pre-bundle's top-level code.
import { Buffer } from "buffer";

const w = window as unknown as Record<string, unknown>;
w.Buffer = Buffer;
w.global = w.globalThis;
