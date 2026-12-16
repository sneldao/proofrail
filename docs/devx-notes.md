# DevX field notes — ProofRail build retrospective

Written for the Cardano DevX team (IOG / AlwaysTrue). ProofRail was built in
~3 days on the official toolkit; this is the unvarnished list of where the
tooling helped, where it fought back, and what we'd fix first. Everything
below was hit for real — each item links the workaround that shipped.

## What worked

- **`cardano-init`** — the scaffold + `just build`/`just test` contract was
  genuinely good. The generated monorepo, blueprint wiring and devnet test
  harness meant "does it build and pass e2e" was one command from minute one.
- **ContractsLibrary `authorization.is_authorized`** — the pluggable
  credential predicate saved real validator complexity. Swapping key-hash
  auth for a script credential later is a datum change, not a rewrite.
- **MeshJS TxBuilder** — `validity({from/until})`, reference-script
  publication via `output({scriptRef})`, and required-signer handling were
  all sufficient for a two-redeemer contract without dropping to raw CBOR.
- **Yaci DevKit** — ephemeral devnet e2e in `just test` was the difference
  between "unit-tested" and "proven". Fast enough to run on every commit.

## Friction, in order of pain

1. **Koios sends no CORS headers.** Any browser dApp must proxy or pay for a
   provider key. We shipped a Vite dev proxy (`/koios-api`) — fine for dev,
   but it means "clone and `npm run dev`" is the *only* keyless path; a
   static deploy needs a CORS-enabled endpoint. A documented, keyless,
   CORS-enabled preprod read endpoint (or official guidance to use a
   same-origin proxy pattern) would remove the single biggest barrier to
   browser-based dApps on testnets.

2. **Mesh `KoiosProvider` always sends `Authorization: Bearer undefined`.**
   Constructed without a token it injects the header anyway, and Koios's
   free tier 403s *any* Authorization header. We patch
   `_axiosInstance.defaults.headers` post-construction
   (`frontend/src/chain.ts`). The provider should omit the header entirely
   when no token is configured.

3. **Koios `tx_info` omits block time.** `fetchTxInfo` returns no timestamp,
   so "when was this UTxO created" — a basic ledger question — requires a
   second `blocks/{hash}` call per tx. For UTxO-set enumeration UIs that's
   N+1 requests. Including `block_time` in `tx_info` (or a bulk endpoint)
   would help every explorer-style frontend.

4. **Yaci DevKit's node has a degenerate hard-fork/era history.** Slot→time
   translation fails for validity bounds beyond the current epoch
   (`TimeTranslationPastHorizon`) because every era bound sits at slot 0.
   Realistic deadlines (hours/days out) can't be expressed as tx validity on
   the devnet — we had to clamp settle windows to the current epoch. This
   made the *devnet less faithful than preprod* for exactly the feature
   (deadlines) our contract is about. Worth a devnet config fix or a
   documented limitation.

5. **`MempoolTxTooSlow` is opaque.** A ~1.8s Plutus evaluation tripped a
   wallclock mempool soft-timeout that surfaced as a bare rejection. A hint
   in the error ("evaluation exceeded mempool budget, retry") would have
   saved an hour of digging through node logs.

6. **Mesh pulls Node `crypto` into the browser bundle.** `pbkdf2Sync`,
   `createHash`, `randomBytes` are imported unconditionally by mnemonic/xprv
   paths a `BrowserWallet` flow never touches. We shimmed them
   (`frontend/src/shims/node-crypto.ts` + `vite-plugin-node-polyfills`) —
   but every new MeshJS browser user will hit this. Lazy-loading the
   Node-dependent paths (or shipping an official browser entry point) would
   remove a whole class of "it doesn't build" first impressions.

7. **`extra_signatories` ≠ payment credentials of inputs.** Mesh only puts
   *explicit* required signers in the script context field; a validator that
   checks "is the attestor a signatory" fails at script-eval time unless the
   builder adds `guard.pubKey(...)`. The datum/script-context docs could
   state this more loudly — it's a subtle, silent failure mode.

## Smaller papercuts

- `aiken` wasn't on PATH in fresh shells (`~/.aiken/bin`) — `just` recipes
  assume it. A `just` bootstrap check with a clear "install via aikup"
  message would help.
- The faucet's programmatic endpoint needs an API key that isn't
  documented where a new builder looks; the web faucet's captcha blocked
  automation entirely. A documented test-ADA path for CI/scripts would help.
- No single "run the frontend" recipe existed until we added `just frontend`
  — the rules ask for "one documented command", and `cd frontend && npm
  install && npm run dev` is three.

## Suggestions, ranked

1. Document (or provide) a keyless CORS path to preprod chain data for
   browser dApps — this blocked our static-deploy story entirely.
2. Fix `KoiosProvider`'s unconditional `Authorization` header.
3. Fix Yaci DevKit's era-history config so validity windows beyond the
   current epoch translate — the devnet should be *more* faithful, not less.
4. Ship (or document) an official MeshJS browser shim for `crypto`.
5. Surface `MempoolTxTooSlow` with actionable detail.

6. **CJS circular requires break under Rollup, not Node.** Post-hackathon we
   found `@harmoniclabs/cbor` has a require cycle
   (`CborString → Cbor/index → SubCborRef → CborString`). Node resolves it by
   entry order; `vite build` evaluated the modules in the unlucky order and
   the entire bundle crashed at eval (`Class extends value undefined`) — a
   blank page in production while `vite dev` worked fine. We patched the
   installed file via `frontend/scripts/patch-cbor-cycle.mjs` (defers the
   require into the two methods that use it). Lesson for the toolkit:
   cardano-init's frontend story should include a *production build smoke
   test* — `vite dev` passing is not evidence the deployed bundle works.
