# Post-Evaluation Results (`v0.4.0`)

All runs in this report were executed **after** the Week 1 `v0.3.0-frozen` evaluation and are stored separately under `evaluations/v0.4.0/`. They are **regression and verification tests of `v0.4.0`**, never mixed into frozen `RESULTS.md`, `runs/{A,B,Best}/`, `traces/decisions.jsonl`, or `PREDICTIONS.md`.

Machine-readable summary from the same raw artifacts: [evaluations/v0.4.0/summary.json](file:///home/ashu/Documents/Tenx/routed-harness-week1/evaluations/v0.4.0/summary.json).

---

## 1. Historical Baseline vs. `v0.4.0` Regression & Unseen Verification

| Suite / Config | Tasks | Passed (95% Wilson CI) | Actual Billed Cost USD | Cost / Passed Task | Cached Input USD | Uncached Input USD | Output USD | Cache Hit Rate | Median Latency (ms) | Mean Wall Time (s) | Attempted Switches |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Historical `v0.3.0` `A`** (`google/gemini-3.5-flash`) | 5 | 0/5 (`0.0%–43.4%`) | $0.2485 | n/a | $0.0135 | $0.2010 | $0.0341 | 40.1% | 7776 | 385.9* | 0 |
| **Historical `v0.3.0` `B`** (`google/gemini-3.1-flash-lite`) | 5 | 1/5 (`3.6%–62.4%`) | $0.1432 | $0.1432 | $0.0265 | $0.0876 | $0.0291 | 75.2% | 2171 | 200.7* | 0 |
| **Historical `v0.3.0` `Best`** (`rules`, `0.3.0`) | 5 | 1/5 (`3.6%–62.4%`) | $0.0730 | $0.0730 | $0.0031 | $0.0483 | $0.0217 | 87.3% | 5192 | 346.7* | 3 |
| **`v0.4.0` Regression (`HELDOUT.md`, `rules`)** | 5 | **1/5** (`3.6%–62.4%`) | **$0.1009** | **$0.1009** | $0.0074 | $0.0669 | $0.0266 | 52.6% | **2361** | **105.0** | 20 |
| **`v0.4.0` Unseen (`subtask-dev-check`, `rules`)** | 1 | **1/1** (`20.7%–100%`) | **$0.0109** | **$0.0109** | $0.0000 | $0.0072 | $0.0037 | 0.0% | 8562 | 85.0 | 0 |

*\*Historical `RESULTS.md` reports median wall time (`385.9s`, `200.7s`, `346.7s`); `v0.4.0` reports mean wall time (`105.0s` regression, `85.0s` unseen). Attempted switch counts count non-virtual transitions from `previous` to `selected` per decision record (`20` in `v0.4.0` regression = `4` escalated/retry calls per task against exhausted OpenRouter `429`, where `previous` stayed `gemini-3.1-flash-lite`; `0` real model switches on `subtask-dev-check` once virtual `router/auto` initial assignment is excluded).*

### Behavioral Improvements Verified Live (`v0.3.0` vs. `v0.4.0` Regression)
- **Gemini 3 `thought_signature` HTTP 400 crashes eliminated:** **`0`** HTTP 400 `thought_signature` errors across all `69` regression calls and `6` unseen calls (vs. immediate crash on `copier-org__copier-2646` call 5 in `v0.3.0`).
- **Preemptive compatibility guard activations:** **`16`** decisions across `4` tasks (`copier`, `hermes-webui`, `fusesoc`, `pyinfra`) logged `compatibilityGuard.applied = true` (`pi-ai strips thoughtSignature across model boundary (google/gemini-3.1-flash-lite -> google/gemini-3.5-flash)`) and routed escalation cleanly to OpenRouter instead of crashing Gemini.
- **`0` policy floor violations & `0` Harbor infrastructure exceptions** across all `6` trials (`5` regression + `1` unseen).
- **Live Level-2 `subtask` execution verified:** `subtask-dev-check` executed `1` live child `subtask` call (`$0.005019` on `google/gemini-3.1-flash-lite`), passed (`reward = 1.0`) at `$0.0109` vs. `$0.0655` estimated Config A (`83.3%` estimated savings), and emitted `6/6` schema-valid `0.4.0` trace records.

---

## 2. Per-Task Breakdown (`v0.4.0`)

| Suite | Task ID | Reward | Wall (s) | Calls | Switches | Compat Guard | `429` Quota Errors | HTTP 400 `thought_sig` | Actual Cost USD | Non-Err Est USD | Uncached In / CacheRead / Out |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Regression | `copier-org__copier-2646` | 0.0 | 117.8 | 9 | 4 | **4** | 4 (OpenRouter) | **0** | $0.0050 | $0.0076 | `16,117 / 8,078 / 495` |
| Regression | `nesquena__hermes-webui-330_interface` | 0.0 | 101.6 | 18 | 4 | **4** | 4 (OpenRouter) | **0** | $0.0285 | $0.0264 | `57,368 / 184,490 / 6,358` |
| Regression | `olofk__fusesoc-776_interface` | **1.0** | 141.3 | 22 | 4 | **4** | 4 (OpenRouter) | **0** | $0.0246 | $0.0287 | `69,994 / 59,019 / 3,721` |
| Regression | `pyinfra-dev__pyinfra-1679_interface` | 0.0 | 87.4 | 10 | 4 | **4** | 4 (OpenRouter) | **0** | $0.0299 | $0.0116 | `99,223 / 18,364 / 3,093` |
| Regression | `sigma67__ytmusicapi-909_interface` | 0.0 | 76.9 | 10 | 4 | 0 | 4 (OpenRouter) | **0** | $0.0130 | $0.0096 | `24,762 / 26,772 / 4,074` |
| Unseen | `subtask-dev-check` | **1.0** | 85.0 | 6 (`5+1`) | 0 | 0 | **0** | **0** | $0.0109 | $0.0088 | `28,666 / 0 / 2,499` |

---

## 3. Estimation Accuracy & Cost Accounting

1. **Regression non-error Google calls (`n = 49`):** Sum of pre-call chosen estimates was **`$0.083893`** vs. **`$0.100896`** provider-reported cost (**`-16.85%`** aggregate, mean absolute error **`$0.001118/call`**). The underestimate is concentrated on `pyinfra` (`$0.011588` est vs. `$0.029904` actual) where `bash` test runs injected large tool outputs (`99,223` uncached tokens) beyond the heuristic `max(256, 4% of prefix)` new-input allowance.
2. **Unseen `subtask-dev-check` (`n = 6`):** Pre-call sum was **`$0.008848`** vs. **`$0.010915`** actual (**`-18.94%`**, MAE **`$0.000984/call`**). Why: the parent's `switchEstimate` for `level = "subtask"` (`$0.001462`) models **one** fresh call, whereas the executed `subtask` subprocess ran multiple child tool turns and billed **`$0.005019`** aggregated via `pi.appendUsage`.
3. **Estimated vs. actual billed cost note:** `actualCostUsd` comes from `@earendil-works/pi-ai` provider-reported token usage multiplied by `policy/router-policy.json` rates. Pre-call `stayEstimate` / `switchEstimate` and Config A receipt deltas are explicitly countersigned `[ESTIMATE]`. `0` actual USD was billed on errored OpenRouter `429` calls (`cost = $0`).

---

## 4. Failure Taxonomy (Separated Root Causes)

- **Provider quota failures (`20` calls across `5/5` regression tasks):** Every non-zero `error` call in `v0.4.0` regression (`4` initial+retry calls on each task) was OpenRouter returning `HTTP 429: free-models-per-day` (`X-RateLimit-Limit: 50, X-RateLimit-Remaining: 0`), matching the pre-run `/api/v1/key` telemetry (`51/50` used).
- **Routing / compatibility failures:** **`0`** (improved from `1` terminal crash in `v0.3.0`).
- **Model / trajectory failures (`4/5` regression tasks):** `copier`, `hermes-webui`, `pyinfra`, and `ytmusicapi` could not complete escalated tier-2 work once OpenRouter `429` blocked escalation. (`fusesoc` still solved its patch and passed `1.0` after falling back / completing on `flash-lite`).
- **Infrastructure / verifier failures:** **`0`** (all `6` containers built and verified cleanly with `0` exceptions).

---

## 5. Free-Provider Sensitivity & Sample-Size Limitations

- **Zero-price bias on OpenRouter `:free`:** Treating `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` as `$0/M` makes cross-provider switches look artificially free (`$0.0000`) while exposing sessions to a `50 req/day` wall. If a paid tier-2 non-Google model (e.g., `$0.75/$3.75` per `1M` like `gemini-3.8-flash`) replaced `:free` on `v0.4.0`'s `20` escalated calls and solved them without `429`, billed spend would rise proportionally and cross-provider cold-cache rewrites (`0` cache read on turn 1 after switch) would become material.
- **Statistical uncertainty (`n = 5`):** `1/5` yields a `95%` Wilson interval of `3.6%–62.4%`, so small pass-rate differences remain below statistical resolution until evaluated at larger sample sizes on paid APIs.

---

## 6. Prospective Predictions Resolution (`PREDICTIONS_V040.md`)

Evaluated strictly against predictions committed in `ca920b2` **before** running `v0.4.0` containers (kept completely separate from frozen historical `PREDICTIONS.md` Brier `0.2742`):

| Event ID | Predicted $p$ | Ref $p_0$ | Realized $y$ | Model $(p-y)^2$ | Ref $(0.5-y)^2$ | Observed Evidence |
|---|---:|---:|---:|---:|---:|---|
| `v040-copier-compat-guard` | 0.90 | 0.50 | **`1`** | 0.0100 | 0.2500 | `compatibilityGuard.applied=true` ×4 on `copier`, `0` Gemini HTTP 400 `thought_signature` errors |
| `v040-quota-429-on-escalated` | 0.92 | 0.50 | **`1`** | 0.0064 | 0.2500 | `429` (`free-models-per-day`) recorded on OpenRouter escalated calls across all `5` regression tasks |
| `v040-fusesoc-regression-pass` | 0.70 | 0.50 | **`1`** | 0.0900 | 0.2500 | `olofk__fusesoc-776_interface` passed (`reward: 1.0`, `141.3s`, `$0.0246`) |
| `v040-unseen-subtask-live` | 0.80 | 0.50 | **`1`** | 0.0400 | 0.2500 | `subtask-dev-check` passed (`reward: 1.0`) with live `level="subtask"` record (`policyVersion="0.4.0"`) |
| **Total (`n = 4`)** | — | — | **4/4** | **Brier = `0.0366`** | **Ref = `0.2500`** | Prospective Brier improves by `0.2134` over uniform reference; limited by small `n = 4` (`1` miss moves score by `0.25`). |

## 7. Reproducibility

- Pinned platform: `@earendil-works/pi-coding-agent@1.8.0` (`@earendil-works/pi-ai@1.8.0`), `harbor==0.28.0`, `adapters.routed_pi:RoutedPi`.
- Validate raw traces & frozen baseline:
  ```bash
  python3 scripts/validate_traces.py evaluations/v0.4.0/traces/regression-decisions.jsonl
  python3 scripts/validate_traces.py evaluations/v0.4.0/traces/independent-decisions.jsonl
  python3 scripts/validate_results.py
  ```
