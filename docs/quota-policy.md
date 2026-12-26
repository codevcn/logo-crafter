# Quota & Free-First Policy (`v0.4.0` Production & `TASK-001` Baseline)

## 1. Cloudflare Workers AI Pricing & Free Tier

- **Daily Free Allocation:** `10,000 Neurons/day` shared across the entire Cloudflare account.
- **Workers Plan Baseline (`A01`):** Verified on `2026-12-08` via sanitized Cloudflare Dashboard Billing evidence (`Workers Free: Active`).
- **Reset Schedule:** `00:00 UTC` daily (`07:00 ICT` / Vietnam time).
- **Integer Accounting (`centiNeurons`, `1 Neuron = 100 centiNeurons`, `O09`):**
  - Input `512×512` tile: `537` centiNeurons (`5.37 Neurons`)
  - Output `512×512` tile: `2,605` centiNeurons (`26.05 Neurons`)
  - Generate `1024×1024` (4 output tiles, 0 inputs): `10,420` centiNeurons (`104.20 Neurons`)
  - Edit `1024×1024` + 1 reference (`<= 512×512`): `10,957` centiNeurons (`109.57 Neurons`)
  - Edit `1024×1024` + 2 references (`<= 512×512`): `11,494` centiNeurons (`114.94 Neurons`)
  - Max single request (`1920×1920` = 16 output tiles + 4 inputs): `43,828` centiNeurons (`438.28 Neurons`)

## 2. Production Four-Tier Authoritative Ledger & Hard Atomic Rules

1. **One Authoritative Transactional Ledger (`A13`, `A03`, `A04`, `TASK-002`, `v0.4.0`):**
   - Consolidates all 4 tiers inside **one single authoritative OS-user-immutable JSON ledger file** resolved from `os.userInfo().homedir` (`<UserHome>\AppData\Local\LogoCrafter\ledger.json` on Windows 11 `x64`, `os: ["win32"]` target in `v0.4.0`), ignoring invocation env vars (`LOCALAPPDATA`, `XDG_STATE_HOME`, `HOME`, `USERPROFILE`, `LOGOCRAFTER_STATE_DIR`), guarded by `ledger.json.lock` and creation sentinel `ledger.json.init`.
   - **Four-Tier Caps:**
     - **Tier 1 (Request):** Validates dimensions (`256..1920`), reference count (`0..4`, `<= 512×512`), `seed + count - 1 <= MAX_SEED`, and `<= 438.28 Neurons` (`43,828 centiNeurons`). `--count 3` consumes **3 separate inference reservations**, not 1.
     - **Tier 2 (Round):** Default `maxRequestsPerRound = 3` and `maxNeuronsPerRound = 1,314.84` (`131,484 centiNeurons`), counting success, failed, and unresolved reservations.
     - **Tier 3 (Task):** Default `maxRoundsPerTask = 3`, `maxRequestsPerTask = 9`, `maxNeuronsPerTask = 3,944.52` (`394,452 centiNeurons`). `taskId` budgets do **NOT** reset across UTC midnight.
     - **Tier 4 (Daily UTC):** Default `dailyLimit = 5,000 Neurons/day` (`500,000 centiNeurons`); configurable daily ceiling exclusively via external administrative OS config up to `10,000 Neurons/day` (`1,000,000 centiNeurons`). Only the daily UTC bucket rolls over at `00:00 UTC`. Active reservations from an expired UTC day fail closed (`BUDGET_EXHAUSTED` / `crashed_unresolved`) right at the `beforeNetworkSend` network dispatch boundary before `transport.fetch()` is invoked (`0` HTTP requests sent).
   - All 4 tiers are checked and reserved inside **one lock acquisition and one atomic `.tmp` → `fsync` → `rename`** write.
2. **Test Isolation & Live E2E Policy (`TASK-002` Work Order §4, `A03`, `A11`):**
   - Production CLI NEVER exposes `--config-dir` or `LOGOCRAFTER_STATE_DIR` overrides and ignores `LOCALAPPDATA`/`XDG_STATE_HOME`/`HOME`/`USERPROFILE` for canonical state resolution. Offline tests inject `{ stateDirectory, transport, clock }` via `createApplication(...)` or the unshipped `tests/helpers/isolated-cli-runner.ts` harness under suite-wide `offline-network-guard.mjs`.
   - `pnpm test:cli:live` (explicit opt-in only, after offline quota & safety tests pass) **shares the authoritative production ledger** (no separate shadow ledger) with per-run protective guardrails (`<= 20` requests / `<= 3,000` estimated Neurons per run within daily/task caps).
   - **Historical Phase 0 Ledger Preservation:** `poc/.out/cloudflare/cloudflare-ledger.json` (`5/6` reqs, `542.48/1,000` Neurons) stays strictly untouched and isolated; never imported into or reset by `@logo-crafter/cli`.
3. **Ownership-Safe Exclusive Locking (`A08`):**
   - Ownership requires `openSync(lockPath, "wx")` + matching `lockToken`; queue cleanup compares `currentChain`; contended/stale locks fail closed (`BUDGET_LOCK_TIMEOUT`) without deleting another owner's lock.
4. **Conservative Monotonic Accounting (`A17`, `O13`):**
   - Every dispatched inference call — including `success`, HTTP `401`/`403`/`429`, `API_ERROR`, timeouts, stream aborts, malformed images, post-inference file write failures, and `crashed_unresolved` — retains **100% of `reservedNeurons` and 1 request** permanently. No `rejected_no_charge`, and no automatic inference retries inside `TASK-002`.
5. **Fail-Closed Validation & Role Separation (`A09`, `A13`, `O14`):**
   - Semantic validator enforces integer centiNeuron sums, unique IDs, bijective `status`/`outcome` pairs, and minimum tile floors (`BUDGET_LEDGER_CORRUPT`). Missing ledger after `.init` fails closed (`BUDGET_LEDGER_CORRUPT`).
   - Production CLI NEVER exposes PoC `--init-ledger` or `allowInitialBootstrap`; `logocrafter init` fails `ALREADY_INITIALIZED` on existing stores, `logocrafter setup` auto-initializes `ledger.json` ONLY when uninitialized (preserving any existing ledger untouched, and `--clear` removes only `credentials.txt`), and `logocrafter quota` is strictly read-only (`--dry-run` is advisory only).
6. **Three-Way Usage Transparency & Threat Model (`R08`, `O04`, `O06`, `O16`):**
   - Reports `estimatedUsage`, `localTrackedUsage`, and `providerReportedUsage` (`null` under scoped token). When ledger reads/persists fail after confirmed PNG output publication (`A08`), emits `accountingUncertain: true` and `completedOutputs` without fabricating fake `usage`.
   - Local UTC accounting depends on the host OS clock; clock anomalies/rollovers between reservation and dispatch are handled fail-closed (`BUDGET_EXHAUSTED` / `crashed_unresolved`). Canonical state identity is strictly OS-user-bound (`os.userInfo().homedir`), so distinct Windows and WSL2/Linux user environments keep independent local ledgers and do not aggregate external Cloudflare usage or other OS identities (`O04`).
   - Protects against accidental corruption, ordinary Agent CLI usage, env-shadow attempts, runaway loops, concurrent OS processes, and crashes — not an adversary with unrestricted OS filesystem write privileges or direct Cloudflare API access outside the CLI.
