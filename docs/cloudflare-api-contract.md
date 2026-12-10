# Cloudflare Workers AI Contract (`@cf/black-forest-labs/flux-2-klein-4b`) (`TASK-002` Production Sync & `TASK-001` Baseline)

## 1. Authentication, Workers Free Baseline & Usage Transparency (`A01`)

- **Model Catalog Check (`0` Neurons, Live-Verified Round 1):**
  - `GET https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/models/search?search=flux-2-klein-4b` -> `HTTP 200`, `success: true`, returns `@cf/black-forest-labs/flux-2-klein-4b`, task `Text-to-Image`.
- **Token Verify (`0` Neurons, Live-Verified Round 1):**
  - `GET https://api.cloudflare.com/client/v4/user/tokens/verify` -> `HTTP 200`, `status: "active"`.
- **Account Metadata (`GET /accounts/{ACCOUNT_ID}`, Live-Verified `403`):**
  - Returned `HTTP 403` (`accountInfoOk: false`) under least-privilege `Workers AI: Read & Edit` token scope (`Account Settings: Read` and `Account Analytics: Read` intentionally omitted).
- **Workers Free Plan Dashboard Verification (`A01`, Captured `2026-12-08T19:59+07:00`):**
  - PII-redacted Cloudflare Dashboard Billing evidence (`cloudflare-workers-free-plan-redacted.png`) directly confirms under `Account settings -> Billing -> Subscribed -> Compute`: **`Workers Free` (`Active`)**, alongside the `"Upgrade to Workers Paid"` (`Scale AI beyond free t...`) banner confirming the account is NOT on Workers Paid. (`Storage & Databases -> R2 Paid` is listed separately.)
- **Usage Transparency & `providerReportedUsage` Limitation (`NEXT-12`):**
  - `estimatedUsage` / `localTrackedUsage`: Round 1 executed 5 requests (`CF-01`..`CF-05`) at `2026-12-08T12:36:39.375Z`–`2026-12-08T12:36:54.954Z` totaling `542.48` estimated Neurons (`poc/.out/cloudflare/cloudflare-ledger.json`, untouched byte-for-byte in Rounds 2 & 3; `0` additional live inference calls in Rounds 2 & 3).
  - `providerReportedUsage`: **`null`** (not exposed in inference response, blocked `403` on `/accounts/{id}`, and absent from Billing modal). Documented free tier limit: `10,000 Neurons/day` resetting `00:00 UTC`.

## 2. Inference Endpoint & Contract-Enforced Validation Boundaries (`A10`, `A12`)

- **Endpoint:** `POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/@cf/black-forest-labs/flux-2-klein-4b`
- **Headers:** `Authorization: Bearer <TOKEN>` (never set manual `Content-Type: multipart/form-data` with native `fetch` + `FormData`).
- **Distinct Pre-Dispatch Dimension Contracts (`A10(1)-(3)`):**
  - **Generated Output (`width`, `height`):** integers strictly in `256..1920`.
  - **Reference Inputs (`inputImages`, `0..4`):** conservative Phase 0 verified limit **`<= 512×512`** (`1 <= width <= 512 && 1 <= height <= 512`). References exceeding `512px` are rejected pre-dispatch (`INVALID_INPUT`) unless explicitly downscaled beforehand (`CF-04` pattern). Every input buffer passes magic-byte, MIME match, `sharp(..., { failOn: "error" })` metadata + full pixel decode, and caller-dimension consistency checks *before* quota reservation; input tiles calculate solely from decoded binary dimensions.
  - **`seed`:** optional integer `0..4294967295`; **`guidance`:** optional finite `(0, 30]`; **`timeoutMs`:** optional integer `100..600000`.
- **Output Dimension Matching & Conservative Settlement (`A10(4)-(5)`, `A17`):**
  - Both binary `image/*` and JSON `result.image` outputs require full `sharp(..., { failOn: "error" })` raster decode AND exact dimension match (`decoded.width === width && decoded.height === height`).
  - **Monotonic Conservative Accounting (`A17`):** Every dispatched inference request — including HTTP `401`/`403`/`429`, other API errors, timeouts, stream aborts, and malformed/mismatched images — retains **100% of `reservedNeurons`** (`estimatedNeurons === reservedNeurons`) rather than assuming no-charge from HTTP status codes alone.
- **Predefined Safe Diagnostics & Numeric-Only Allowlists (`A12`, `A16`):**
  - Network/timeout catch branches emit predefined static error summaries only (never forwarding raw `err.message` or `String(err)`).
  - `summarizeProviderErrorCodes()` accepts ONLY integers `0..999999` or numeric strings `/^[0-9]{1,6}$/`. Raw provider bodies are withheld.
  - `verifyCloudflareAuth()` strictly allowlists `modelTask` (`Text-to-Image` | `Image-to-Image` | `unrecognized`), `tokenStatus` (`active` | `disabled` | `expired` | `unrecognized`), and `accountType` (`standard` | `enterprise` | `unrecognized`).

### 2A. Live-Verified Capabilities (`CF-01` .. `CF-05`, `2026-12-08T12:36:39Z`–`12:36:54Z`)

| Capability / Field | Live Evidence | Observed Reality |
|---|---|---|
| Endpoint `POST /ai/run/@cf/black-forest-labs/flux-2-klein-4b` | `CF-01`..`CF-05` | HTTP `200 OK` |
| `prompt` (`string`) | `CF-01`..`CF-05` | Worked; typography typo caveat observed (`CF-02`: `"LOGO CRAFTEER"`) |
| Output `width=1024`, `height=1024` | `CF-01`..`CF-05` | All 5 outputs matched `1024×1024` JPEG |
| `seed=42`, `seed=101`, `guidance=7` | `CF-01`, `CF-02` | Accepted with HTTP `200` |
| `input_image_0` (`512×512` & `384×384` PNG) | `CF-03`, `CF-04`, `CF-05` | Accepted with HTTP `200` |
| `input_image_1` (`384×384` PNG, 2 inputs) | `CF-05` | Accepted HTTP `200`, strongly favored `input_image_1` |
| JSON Response Envelope | `CF-01`..`CF-05` | `application/json`; keys `["result", "success", "errors", "messages"]`; `result.image` plain Base64 |
| Output Binary Format | `CF-01`..`CF-05` | All 5 decoded to **JPEG** (`FF D8 FF`), `1024×1024` |

### 2B. Documented-Only Capabilities (Not Live-Verified in Phase 0)

| Capability / Field | Source | Status in Phase 0 |
|---|---|---|
| Output `width` / `height` extremes (`256..1920`, non-1024) | Cloudflare FLUX.2 Klein docs | Enforced by local validator & tested via `256×256` / mismatch mocks; not live-called |
| `input_image_2`, `input_image_3` (3–4 reference images) | Cloudflare FLUX.2 Klein docs | Validator allows `<= 4`; live tests stopped at 2 (`CF-05`) |
| Direct binary `image/*` HTTP response branch | Adapter defensive branch | Tested in Vitest mocks (`CF-09b`, `CF-11d`); live returned JSON |
| PNG / WebP live responses from FLUX.2 Klein 4B | Adapter magic-byte matrix | Supported by validator & `256×256` PNG mocks; live returned JPEG only |
| Exact documented bounds on `guidance` / `seed` | General FLUX API docs | Client validates `seed` uint32 & `guidance` `(0,30]`; extremes not probed live |
| Account Metadata & Analytics usage APIs | Cloudflare REST docs | Returned `403` under scoped token; plan verified via redacted Billing modal |

## 3. Live & Mock Verification Matrix Summary (`CF-01` .. `CF-19`, `SEC-01`)

| Test ID | Scenario | Mode | Verified Outcome |
|---|---|---|---|
| `CF-01`..`CF-05` | Live Text-to-Image & Single/Multi-Ref Edit (`Flux.2 Klein 4B`) | Live (R1) | `PASS` (R1 untouched; `5` reqs, `542.48` Neurons; `CF-02`/`CF-05` caveats noted) |
| `CF-06`..`CF-06c` | Missing creds, quoted parser, `..cache`/`..secrets`/nested/junction containment + sibling allowance | Unit/Mock (`TASK-001R`) | `PASS` — zero path leaks; exact segment-boundary `..` check blocks dot-prefixed child dirs |
| `CF-07`..`CF-07d` | Prompt/output bounds/seed/guidance/timeout + `>512px` ref rejection + byte billing | Unit/Mock (`TASK-001R`) | `PASS` — Pre-dispatch `INVALID_INPUT`; oversized refs blocked before reserve |
| `CF-08`..`CF-09` | HTTP 401/network/timeout predefined static messages, allowlisted discovery fields, full Neuron retention | Unit/Mock (`TASK-001R`) | `PASS` — drops raw `err.message`, arbitrary error codes, unvalidated provider strings |
| `CF-10` | Rate limit HTTP 429 | Unit/Mock (`TASK-001R`) | `PASS` — Stops immediately (`RATE_LIMITED`), 1 HTTP call, retains 100% `reservedNeurons` |
| `CF-11` | Bad JSON, truncated PNG, `1×1` & `1024×1024` output mismatches, valid `256×256` | Unit/Mock (`TASK-001R`) | `PASS` — Dimension mismatches fail `MALFORMED_IMAGE` keeping `reservedNeurons` |
| `CF-12`..`CF-15` | Request/Neuron cap, async races, Windows OS multi-proc + crash, corruption | Unit/Proc (`TASK-001R`) | `PASS` — All caps/races/crash/corrupt/unwritable ledger paths fail-closed |
| `CF-16`..`CF-20` | Historical V1 ledger, lock owner preservation, contention, semantic validation, missing historical ledger fail-closed | Unit/Proc (`TASK-001R`) | `PASS` — Owner lock intact on waiter timeout; all under-accounting & missing ledgers blocked |
| `SEC-01` | Quoted JSON creds, all 6 aliases, `.out`/`.log`, `..cache` inside repo & NTFS junction block | Unit (`TASK-001R`) | `PASS` — Catches JSON/alias/`..cache` leaks; blocks NTFS junction without dereferencing |

## 4. Production Adapter Constants, Resource Limits & Allowlists (`TASK-002` — `D03`, `D04`, `D05`)

- **Local Protective Constants (`D04`, `A04`, `A05`, `A06`):**
  - `MAX_REFERENCE_IMAGES = 4`, `MAX_REFERENCE_DIMENSION = 512`, `MAX_REFERENCE_PIXELS = 262_144`
  - `MAX_INPUT_BYTES = 8_388_608` (8 MiB/image), `MAX_TOTAL_REFERENCE_BYTES = 33_554_432` (32 MiB) — enforced during chunked `O_RDONLY | O_NOFOLLOW` descriptor reading (`readBoundedRegularFile`) before full `sharp` decode (`A06`).
  - `MIN_OUTPUT_DIMENSION = 256`, `MAX_OUTPUT_DIMENSION = 1920`, `MAX_DECODED_PIXELS = 3_686_400`
  - `MAX_RESPONSE_BYTES = 25_165_824` (24 MiB enforced on stream read, never trusting `Content-Length` alone)
  - `MAX_BASE64_CHARS = 16_777_216`, `MAX_DECODED_IMAGE_BYTES = 12_582_912` (12 MiB)
  - `MAX_AUTH_RESPONSE_BYTES = 1_048_576` (1 MiB), `MAX_PROMPT_BYTES = 8_192` (8 KiB)
  - `DEFAULT_TIMEOUT_MS = 120_000`, `MAX_TIMEOUT_MS = 600_000` — single unified HTTP deadline via `executeBoundedHttpRequest()` spans `beforeNetworkSend` (UTC rollover check `A04`) -> `transport.fetch()` -> response headers -> full streamed body reading (`A05`), using a referenced bounded `10ms` stream cancellation timer (`cancelStreamBounded`, `A13`/`A17`, cleared in `finally`) with swallowed rejections so slow, hung, or rejecting stream cancellation promises neither stall timeout/overflow completion nor let standalone CLI Node processes exit before emitting structured `TIMEOUT` (`B15`).
  - Animated or multi-page raster inputs are rejected deterministically (`INVALID_INPUT` / `MALFORMED_IMAGE`).
- **Output Normalization (`D03`) & Strict Metadata Allowlist (`D05`):**
  - Decoded JPEG/PNG/WebP output bytes passing exact requested dimensions (`width × height`) are converted/normalized via `sharp` to PNG before writing `.png` outputs.
  - Provider returns strictly allowlisted `ProviderMetadata` (`{ provider: "cloudflare", model: "@cf/black-forest-labs/flux-2-klein-4b", responseMode: "json-base64" | "binary", sourceFormat: "jpeg" | "png" | "webp", outputFormat: "png", width, height, byteSize, durationMs }`) and never exposes `envelopeKeys`, `resultKeys`, HTTP headers, or arbitrary strings.
