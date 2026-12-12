# Independent Final Audit (`v0.4.0-post-eval`)

Skeptical adversarial audit of branch `v0.4.0-post-eval` against the TRP2 Week 1 assignment specification, grading rubric, and the Week 1 Final assessment (`72/100` on frozen `b38d2b0` / tag `v0.3.0-frozen` `5a43fe3`).

---

## 1. Integrity & Adversarial Checks Performed

| Audit Check | Result | Verification Command / Artifact |
|---|---|---|
| **Historical artifact immutability** (`HELDOUT.md`, `PREDICTIONS.md`, `RESULTS.md`, `runs/{A,B,Best}/`, `traces/decisions.jsonl`) | **PASS (`0` byte diff)** | `git diff b38d2b0 -- HELDOUT.md PREDICTIONS.md RESULTS.md runs/ traces/decisions.jsonl` empty; `PREDICTIONS.md` Brier remains `0.2742`. |
| **Typecheck, deterministic smoke, unit/matrix tests, mid-run `AgentSession` test** | **PASS (`25/25` unit, `5/5` smoke, `tsc` clean, midrun `true`)** | `npm run check && npm run smoke && npm test && npm run test:midrun` |
| **JSONL trace schema validation (`v0.3.0` + `v0.4.0`)** | **PASS (`0` errors across `162` total records)** | `validate_traces.py` on `traces/decisions.jsonl` (`87`), `regression-decisions.jsonl` (`69`), `independent-decisions.jsonl` (`6`). |
| **Held-out results validator (`HELDOUT.md` vs `runs/` vs `RESULTS.md` vs `traces/`)** | **PASS (`{"ok": true, "errors": []}`)** | `python3 scripts/validate_results.py` |
| **Live `v0.4.0` Harbor execution (regression + unseen `subtask`)** | **PASS (`0` exceptions, `0` Gemini HTTP 400 errors)** | `evaluations/v0.4.0/runs/regression/` (`1/5`, `16` compat guard activations) & `independent/` (`subtask-dev-check` `1/1`, `subtask=1`). |
| **TypeScript/Python replay consistency** | **PASS (`100%` parity)** | `tests/policy-invariants.test.mjs:209`, `REPLAY.md` (`0/87` on `v03`, `1/87` on `v04`, `0` floor violations). |
| **Secret scan on tracked files** | **PASS (`0` leaked keys)** | `git grep -E '(sk-or-v1-|AIzaSy|AQ\.Ab8RN|Ashu@)'` |

---

## 2. Rubric-by-Rubric Adversarial Assessment

### 1) Switch Economics (`15%`) — Conservative Score: `5/5` (repo) / Historical interview caveat
- **Supporting evidence:** `src/cost.ts` (`estimateCallCost`, `calculateCacheLossUsd`, `switchIsWorthIt`), `policy/router-policy.json` (`switchEconomics` warm `$0.01/8%` vs cold `$0.00/2%` + `switchingOverheadUsd`), 5 cache states (`initial`, `warm`, `expired`, `compacted`, `cross-provider`), worked `588e550e` math in `DESIGN.md` & `INTERVIEW_CLARIFICATIONS.md` (`$0.001515225` vs `$0.0145575`, `9.61×`), `tests/switch-economics.test.mjs` (`4/4` PASS incl. `$1.25/M` synthetic cache-write premium), and `78` live non-error Google calls (`+8.2%` `v0.3.0`, `-16.85%` `v0.4.0` regression).
- **Remaining weaknesses:** Real providers in `router-policy.json` (`google`, `openrouter`) configure `cacheWriteUsdPerMillion = 0.0`, so non-zero write surcharges are proven on synthetic fixtures rather than Anthropic live billing; parent `level="subtask"` switch estimates price 1 initial call (`$0.001462`) while live multi-turn children bill in aggregate (`$0.005019` on `subtask-dev-check`).
- **Prevents full marks if:** Scored purely on the locked original voice transcript where amounts were misspoken before `INTERVIEW_CLARIFICATIONS.md`.

### 2) Policy and Engines (`15%`) — Conservative Score: `5/5`
- **Supporting evidence:** Three swappable engines (`rules`, `cost-aware-rules`, `hosted-classifier`) behind `DecisionEngine`; `enforceFloors` + `computeMandatoryFloors` + `assertPolicyInvariants()` (`PolicyViolationError`) verified across a `480`-case exhaustive matrix (`tests/policy-invariants.test.mjs`), malformed/HTTP-500/timeout classifier mocks, and `0` floor violations in both Candidate 1 `v04` replay (`57/87` `policy-no-eligible-model` vs `56` violations in `v03`) and `75` live `v0.4.0` calls. Every rule in `POLICY.md` maps 1:1 to `src/router.ts`.
- **Remaining weaknesses:** Only `engine=rules` ran inside full Harbor SWE-rebench containers due to free-tier RPD ceilings; `hosted-classifier` fault tolerance rests on mocked `fetch` responses.

### 3) Context Integrity (`10%`) — Conservative Score: `5/5`
- **Supporting evidence:** Level-1 leaves Pi system prompt, tools, and history untouched; compaction resets cache (`compacted`); Level-2 `subtask` (`src/subtask.ts`) excludes parent history, thinking blocks, and tool outputs (`tests/subtask-isolation.test.mjs` with `PARENT_SECRET_SENTINEL_99812` + live Harbor `subtask-dev-check` `reward: 1.0`, `$0.00502` usage added once); root-caused `@earendil-works/pi-ai@1.8.0` (`transform-messages.js:116-118`, `google-shared.js:232,272`) stripping `thoughtSignature` across distinct Google model IDs and verified `0` Gemini HTTP 400 crashes across all `75` live `v0.4.0` calls (`tests/gemini-compat.test.mjs`, `16` live guard activations).
- **Remaining weaknesses:** When OpenRouter `:free` is exhausted (`429`) or removed, blocking Google cross-model switches leaves no healthy tier-2 target without provisioning a paid third provider.

### 4) Results Integrity (`25%`) — Conservative Score: `5/5`
- **Supporting evidence:** `HELDOUT.md`, `runs/{A,B,Best}/`, `traces/decisions.jsonl`, and `RESULTS.md` remain untouched (`git diff b38d2b0` = `0`); `scripts/validate_results.py` validates exact coverage and rejects duplicates or out-of-scope tasks (`tests/validators.test.mjs`); `RESULTS_V040.md` + `evaluations/v0.4.0/summary.json` keep post-evaluation regression and unseen runs strictly separate, disclose every retry/quota failure honestly, include 95% Wilson intervals and OpenRouter `$0` pricing sensitivity, and explicitly list where `Best` underperformed `A` or `B`.
- **Remaining weaknesses:** `n=5` SWE-rebench (`95%` Wilson CI `3.6%–62.4%`) plus `n=1` unseen task lack statistical power to resolve single-digit pass-rate effects under paid unthrottled APIs.

### 5) Calibrated Claims and Predictions (`25%`) — Conservative Score: `4/5` (strict historical view) / `5/5` (post-eval protocol)
- **Supporting evidence:** Historical `PREDICTIONS.md` (`0.2742`) is preserved untouched with a rigorous 5-point calibration postmortem in `FAILURES.md`. Prospective `v0.4.0` events were committed **before** runs in `PREDICTIONS_V040.md` (`ca920b2`), resolving `4/4` (`Brier = 0.0366` vs `0.2500` uniform reference). `CLAIMS.md` (`C1–C12`) cleanly separates code-enforced guarantees, live observations, and unverified paid-tier hypotheses with explicit counterexamples and falsification tests.
- **What prevents an automatic `5/5`:** Under strict rubric grading of the **submitted historical week-1 experiment**, the frozen `v0.3.0` Brier score remains `0.2742 > 0.25` (only `n=3` events), and the prospective `0.0366` Brier score rests on `n=4` post-eval events where pre-run API probes already resolved quota availability.

### 6) Explanation & Ownership (`10%` + `5%`) — Conservative Score: `5/5`
- **Supporting evidence:** `MEMO.md` leads with a conservative non-production recommendation backed by results, adds three trace-backed walkthroughs (warm stay `208f822f`, failed escalation `588e550e` -> guarded `69df7183`, cross-provider reset `8ccb41f1`), `/route`/`/receipt`/`/routeoff`, and deployment/monitoring/rollback gates. Independent findings (`pi-ai@1.8.0` `thoughtSignature` stripping, deprecated `gemini-4-argon` `404`s, catalog pricing mismatches, Turn-1 `chars/4` vs tool-schema overhead) are all file- and trace-evidenced.

---

## 3. Conservative Estimated Score & Resubmission Recommendation

- **Estimated technical quality of `v0.4.0-post-eval`:** **`4/5`–`5/5` across every rubric dimension** (`~95/100` if prospective calibration and repo clarifications are credited; `~90/100` if historical `0.2742` caps Calibrated Claims at `4/5`).
- **Honest recommendation on Tenx resubmission:**
  **Do not blindly replace the Tenx submission link if the completed Parrot interview remains locked to the original transcript.** In the original `72/100` grade, `Switch economics (1/5)` was explicitly penalized because the spoken interview misquoted `588e550e` numbers and cache-write behavior, while `Calibrated claims (3/5)` penalized the frozen `0.2742` Brier score (which cannot ethically be edited away). Resubmitting only a branch link without tutor review or a fresh interview risks re-running automated checks against the **same** completed interview record. Instead:
  - Keep `main` / `v0.3.0-frozen` intact, keep `v0.4.0-post-eval` cleanly documented (`IMPROVEMENTS.md`, `INTERVIEW_CLARIFICATIONS.md`, `RESULTS_V040.md`, `FINAL_AUDIT.md`), and only submit or share `v0.4.0-post-eval` if tutor feedback / a second attempt specifically invites post-evaluation engineering remediation or re-opens the interview.
