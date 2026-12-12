# Interview Source of Truth (`INTERVIEW_SOURCE_OF_TRUTH.md`)

Verified code, threshold, trace, and version facts from the repository to keep future oral explanations 100% consistent with whichever branch is graded.

---

## 1. Critical Branch Fact Before Answering Any Question
- **`origin/main` (`b38d2b0`) = `v0.3.0` (currently on GitHub before pushing remediation).**
  - Had single switching threshold (`$0.01`, `8%`) — **no** explicit cold-cache threshold rule.
  - `enforceFloors` (`b38d2b0:src/router.ts:69-116`) early-returned `defaultMinimumTier` (`tier 1`) on unknown models (`!suggested`), bypassing `sensitiveMinimumTier = 2` (`56/87` diffs in Replay Candidate 1).
  - Did **not** have `PolicyViolationError`, `assertPolicyInvariants`, `compatibilityGuard`, or `"blocked"` trace logging.
- **`v0.4.1-remediation` (local HEAD) = `v0.4.0` + fail-closed trace/validator remediation (`ROUTER_VERSION = "0.4.1"`).**
  - Push `v0.4.1-remediation` -> `main` (preserving `v0.3.0-frozen` tag at `5a43fe3` and frozen artifacts) **before** resubmitting so GitHub `main` matches these facts!

---

## 2. Exact Execution Pipeline & Functions in `src/router.ts` (`v0.4.1`)

Called inside `evaluateDecision` (`src/router.ts:538`):
1. `engine.suggest(engineInput)` -> Advisory engine (`rules`, `cost-aware-rules`, or `hosted-classifier`) suggests `{ provider, modelId, thinkingLevel, confidence, rationale, signals }`.
2. `computeMandatoryFloors(engineInput)` (`src/router.ts:121-137`) -> Computes `hardBaseFloor = max(defaultMinimumTier=1, neverBelowTier=1, sensitive ? sensitiveMinimumTier=2 : 0)`, `mandatoryMinTier = max(hardBaseFloor, failing ? failedStepUpMinimumTier=2 : 0)`, `costCeilingTriggered` (`cumulativeCostUsd >= 2.50 && !sensitive`), and `effectiveMinTier`.
3. `enforceFloors(rawSuggestion, engineInput)` (`src/router.ts:178-229`) -> Replaces unlisted/removed models using `floors.mandatoryMinTier` (`allowed-model-fallback`), raises below-floor suggestions (`sensitive-path-floor` / `failure-step-up-floor`), or throws `PolicyViolationError` + structured `blockedTrace` (`buildBlockedTrace`, `collectCandidateRejections`).
4. `applyCeilingAndLatency(...)` (`src/router.ts:231-283`) -> Enforces `costCeilingUsdPerTask = $2.50` on non-sensitive work (`cost-ceiling-cap` -> `hardBaseFloor`, `low` thinking) and clamps `high`/`xhigh`/`max` to `medium` if `lastDurationMs > 90,000 ms` (`+latency-target-guard`).
5. `applyNoSwitchRules(...)` (`src/router.ts:285-340`) -> Keeps `previous` on `retry` (`no-switch-retry`) and blocks step-downs when `consecutiveProgressTurns < 2` (`step-down-progress-gate`), **only if `previous` is allowlisted and `>= effectiveMinTier`**.
6. `cacheStateFor(...)` (`src/router.ts:342-381`) -> Returns `{ warm, stayState, millisecondsSinceLastCall, cacheLifetimeSeconds, compactionSinceLastCall }`: checks `"initial"` -> `"compacted"` (`compactionResetPending` or branch compaction increase) -> `"warm"` (`elapsed < cacheLifetimeSeconds * 1000`, `300s`) -> `"expired"`. Cross-provider moves record `cacheState.state = "cross-provider"`.
7. Compatibility Guard (`src/router.ts:676-854`, `hasIncompatibleGoogleToolHistory` at `:90`) -> Blocks switching across distinct Google Gemini `>=3` model IDs after `toolCall` turns carrying `thoughtSignature` (`pi-ai@1.8.0` `transform-messages.js:116-118` strips `thoughtSignature` across model boundaries); picks floor-compliant compatible `previous` or cross-provider model, else blocks (`PolicyViolationError`).
8. Switch Economics (`estimateCallCost`, `calculateCacheLossUsd`, `switchIsWorthIt` in `src/cost.ts:7-124`) -> Prices prefix `P`, `newInput = max(256, floor(0.04*P))`, `output = 900`, `cacheRead`, `cacheWrite`, `input`, and `switchingOverheadUsd`:
   - **Warm cache (`cache.warm === true`):** Requires savings `>= $0.01` AND `>= 8%`; blocks low-value moves as `cache-aware-no-switch`.
   - **Cold cache (`cache.warm === false`):** Requires savings `>= $0.00` AND `>= 2%` (`cold-cache-switch-allowed` vs `cold-cache-stay`).
   - **Mandatory step-ups:** Override negative single-call savings (`+step-up-despite-switch-cost` if warm, `+cold-cache-escalation` if cold).
9. `assertPolicyInvariants(...)` (`src/router.ts:506-536`) -> Final non-bypassable check on allowlist, `effectiveMinTier`, `sensitiveMinimumTier`, and tool compatibility. Any failure (including Pi `modelRegistry.find` miss in `makeRoute` `:1050` or blocked `planSubtaskRoute` in `src/subtask.ts:325`) logs `taskOutcome: "blocked"` with `violatedConstraints` + `rejectedCandidates` and prevents the API/subprocess call.

---

## 3. Exact Worked Trace Numbers (Verified Against `traces/decisions.jsonl`)

- **Warm stay (`208f822f`, FuseSoC `v0.3.0`):** `previous` & `selected = google/gemini-3.1-flash-lite`, `warm: true` (`2,725 ms`), `stayEstimate = $0.00199405` (`18,402` cacheRead, `736` new in, `900` out), `actualUsage = $0.002018625` (`16,435` cacheRead, `2,105` in, `721` out, `$0.000025` delta, `PASS`).
- **Capability escalation + `v0.3.0` crash (`588e550e`, Copier `v0.3.0`):** `turnsWithoutProgress = 3` -> switched `gemini-3.1-flash-lite -> gemini-3.5-flash` (`+step-up-despite-switch-cost`). `P = 4,049` (`8,042 ms`, warm), `N = 256`, `O = 900`:
  - `stayEstimate = $0.001515225` (`4049 * $0.025/M + 256 * $0.25/M + 900 * $1.50/M`; write rate `$0`).
  - `switchEstimate = $0.0145575` (`4305 * $1.50/M + 900 * $9.00/M`; `9.61×` jump).
  - `v0.3.0` crashed with Gemini HTTP 400 (`actualUsage.cost = $0`). `v0.4.0` `69df7183` diverted to OpenRouter via `+compatibility-guard` (`0` HTTP 400s across `75` live calls).
- **Cross-provider cache reset (`8ccb41f1`, Hermes WebUI `v0.3.0`):** `auth/` path triggered `sensitiveMinimumTier = 2`. `gemini-3.1-flash-lite` (`32,604` warm prefix, `stayEstimate = $0.0024911`) -> `nemotron-3-ultra:free` (`switchEstimate = $0`). OpenRouter reported `cacheRead: 0`, `input: 40,445`, `cost: $0` (`toolUse`), followed by `1,086,450` cached tokens on subsequent OpenRouter turns.

---

## 4. Sub-Task Isolation & Calibration Figures
- **`subtask` (`src/subtask.ts:51-67, 268-415`):** Child `pi --mode json -p --no-session --no-extensions --tools <tools>` receives **only** `title`, `mode`, `targetPaths`, `spec`, and 2 isolation constraints via `buildSubtaskSpecPrompt`. Excludes all parent messages, reasoning/thinking blocks, tool calls/outputs, and session files. Usage reported once via `pi.appendUsage({ kind: "subagent", ... })`.
- **Historical vs. Prospective Brier Scores:** Historical `PREDICTIONS.md` = **`0.2742`** ($N=3$, `0.7225` from `copperline-router-release` `0.15->1`). Pre-registered `PREDICTIONS_V040.md` = **`0.0366`** ($N=4$, vs `0.2500` uniform ref).
