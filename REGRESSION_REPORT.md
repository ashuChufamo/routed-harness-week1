# Regression Report (`REGRESSION_REPORT.md`)

Reproducible verification matrix across TypeScript compilation, unit/adversarial tests, controlled Pi integration, JSONL traces, Harbor results/claims validators, policy replay, and live Docker Harbor evaluations.

---

## 1. Local & Offline Verification Commands (Exact Observed Results)

| Check | Exact Command | Outcome | Notes |
|---|---|---|---|
| **TypeScript check** | `npm run check` (`tsc --noEmit`) | PASS (exit `0`) | Zero compile or type errors across `src/` and `scripts/` |
| **CLI/Router smoke** | `npm run smoke` (`node scripts/smoke-router.cjs`) | PASS (`5/5`, exit `0`) | Routine tier, sensitive floor, sticky retry, 3 traces, pricing |
| **Full unit & adversarial suite** | `npm test` (`node --test tests/*.test.mjs`) | **PASS (`30/30`, `0` fail, `0` skip)** | Covers all 6 test files (`gemini-compat`, `policy-invariants`, `router`, `subtask-isolation`, `switch-economics`, `validators`) |
| **Controlled `AgentSession` mid-run** | `npm run test:midrun` (`node scripts/test-midrun-model-change.mjs`) | PASS (`switchedImmediatelyOnNextCall: true`) | Verified `pi.setModel()` in `tool_execution_end` on Pi `1.8.0` |
| **Trace schema validation (historical)** | `python3 scripts/validate_traces.py traces/decisions.jsonl` | PASS (`records=87 errors=0`) | Verifies all frozen `v0.3.0` held-out decision traces |
| **Trace validation (`v0.4.0` regression)** | `python3 scripts/validate_traces.py evaluations/v0.4.0/traces/regression-decisions.jsonl` | PASS (`records=69 errors=0`) | Verifies all `v0.4.0` regression traces (`0` secret leaks) |
| **Trace validation (`v0.4.0` unseen)** | `python3 scripts/validate_traces.py evaluations/v0.4.0/traces/independent-decisions.jsonl` | PASS (`records=6 errors=0`) | Verifies live `subtask` + parent traces |
| **Strict evaluator (`HELDOUT.md`)** | `python3 scripts/evaluate_runs.py --heldout HELDOUT.md` | PASS (`validation.ok=true, errors=[]`) | Verifies `A`, `B`, `Best` metrics + strict task/cross-config isolation |
| **Held-out results validator** | `python3 scripts/validate_results.py` | PASS (`{"ok": true, "errors": []}`) | Reconciles `HELDOUT.md` vs `runs/` vs `RESULTS.md` vs `traces/` |
| **Claims & Brier validator** | `python3 scripts/validate_claims.py --json` | PASS (`ok=true, claimsChecked=12`) | Recalculates `hist=0.2742`, `prosp=0.0366`; flags `4` semantic caveats |
| **Replay (`v03` frozen policy)** | `replay_policy.py --traces traces/decisions.jsonl --mode v03` | PASS (`total=87, changed=0`) | Deterministic `0/87` parity with `v0.3.0-frozen` |
| **Replay (`v04` default policy)** | `replay_policy.py --traces traces/decisions.jsonl --mode v04` | PASS (`total=87, changed=1, floorViolations=0`) | Diverts `588e550e` via compat guard (`-$0.014557` delta) |
| **Replay (`no-openrouter` Candidate 1)** | `replay_policy.py --mode v04` (`openrouter` removed, fail floor `3`) | PASS (`total=87, successfulDecisions=30, blockedDecisions=57, floorViolations=0`) | Blocks `57` incompatible/below-floor turns safely (`0` violations vs `56` in `v03`) |

---

## 2. Live Harbor Evaluations (`runs/` Frozen vs. `evaluations/v0.4.0/` Separate)

- **Frozen `HELDOUT.md` (`v0.3.0`, `runs/{A,B,Best}`):** `A` `0/5` (`$0.2485`), `B` `1/5` (`$0.1432`), `Best` `1/5` (`$0.0730`, `87.3%` cache hit, `1` Gemini HTTP 400 crash on `copier-2646` call 5 `588e550e`).
- **Separate `v0.4.0` Regression (`HELDOUT.md`, `evaluations/v0.4.0/runs/regression/`):** `1/5` (`olofk__fusesoc-776_interface` passed in `141.3s`, `$0.0246`), `$0.1009` total, `52.6%` cache hit, `2361 ms` median latency, **`16` `compatibilityGuard` activations**, **`0` Gemini HTTP 400 errors**, `0` exceptions. All `20` escalated OpenRouter calls across the 5 tasks hit `429: free-models-per-day` (matching pre-run `51/50` telemetry).
- **Separate `v0.4.0` Unseen Task (`evaluations/v0.4.0/runs/independent/`):** `subtask-dev-check` passed **`1/1`** (`85.0s`, `$0.0109`, `6` calls including `1` live child `subtask` execution on `google/gemini-3.1-flash-lite` costing `$0.005019`, `0` exceptions).

## 3. Functional Scope Not Re-Executed Live on `v0.4.1`

- No additional API billing was spent re-running Harbor SWE-rebench containers after `v0.4.1` trace/validator additions (`buildBlockedTrace` / `rejectedCandidates` / `validate_claims.py` / strict `evaluate_runs.py`); all `v0.4.1` paths are verified by deterministic `npm test` (`30/30`), Python validators, and offline replay.
- `cost-aware-rules` and `hosted-classifier` remain unit-, fault-, and smoke-tested rather than run end-to-end across 5 SWE-rebench Harbor tasks.
- Non-zero `cacheWriteUsdPerMillion` surcharges are verified on synthetic fixtures (`$1.25/M`), not billed live on Anthropic.
