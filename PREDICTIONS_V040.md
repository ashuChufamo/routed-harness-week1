# Prospective Predictions (`v0.4.0` Post-Evaluation Protocol)

Committed on branch `v0.4.0-post-eval` **before** executing any `v0.4.0` Harbor container runs. Preserves historical `PREDICTIONS.md` (`6001e3c`, Brier score `0.2742`) completely untouched.

## Scope & Evaluation Sets
1. **Regression Set (`evaluations/v0.4.0/runs/regression/`):** The 5 tasks in `HELDOUT.md`, re-run under `RoutedPi` with `v0.4.0` (`engine=rules`), separately labelled as post-evaluation regression (never mixed with `runs/{A,B,Best}`).
2. **Preselected Unseen Task (`evaluations/v0.4.0/runs/independent/`):** `evaluations/v0.4.0/unseen-task/subtask-dev-check` (isolated multi-file Node.js ledger rounding task requiring live Level-2 `subtask` delegation + `bash` verification).

## Pre-Run Quota Baseline (Observed via `/api/v1/key` & `curl -4` Probes Prior to Execution)
- `openrouter` `:free`: `51/50` daily requests used (`remaining: 0`, HTTP `429` until `00:00 UTC`).
- `google/gemini-3.5-flash`: `20/20` RPD exhausted (`HTTP 429` until `08:00 UTC`).
- `google/gemini-3.1-flash-lite`: `HTTP 200 OK` (`250,000 TPM` free-tier limit active).

## Prospective Event Predictions & Resolution Criteria

| Event ID | Event Definition & Resolution Criteria | Predicted $p$ | Reference Forecast (Uniform 0.50) | Evidence Supporting Probability |
|---|---|---:|---:|---|
| `v040-copier-compat-guard` | On `copier-org__copier-2646`, `v0.4.0` fires `compatibilityGuard` (`applied: true`) blocking `google/gemini-3.5-flash` and avoids the Gemini HTTP 400 `missing thought_signature` crash seen in `v0.3.0`. (`1` if trace records `compatibilityGuard.applied=true` and `0` Gemini 400 `thought_signature` errors; `0` otherwise.) | 0.90 | 0.50 | Verified in unit/regression test `Copier 588e550e regression` (`tests/gemini-compat.test.mjs`) and offline replay of `traces/decisions.jsonl` (`1/87` diffs); residual `0.10` accounts for differing trajectory paths under `gemini-3.1-flash-lite`. |
| `v040-quota-429-on-escalated` | At least one escalated/sensitive `v0.4.0` regression task (`copier`, `ytmusicapi`, or `hermes-webui`) hits `429` after routing to OpenRouter `:free` (`0/50` remaining) or `gemini-3.5-flash` (`0/20` remaining). (`1` if any `v0.4.0` regression trace records `error` from `429`; `0` otherwise.) | 0.92 | 0.50 | Direct pre-run `/api/v1/key` telemetry shows `free_model_daily_requests.remaining = 0` and Key 1 `gemini-3.5-flash` is at `20/20` RPD; residual `0.08` accounts for a trajectory solving purely on `flash-lite` without escalating. |
| `v040-fusesoc-regression-pass` | `olofk__fusesoc-776_interface` passes (`reward: 1.0`) on `v0.4.0` (`google/gemini-3.1-flash-lite` routine path). (`1` if `reward == 1.0`; `0` otherwise.) | 0.70 | 0.50 | Passed previously in both `B` (`1/1`) and `v0.3.0` `Best` (`1/1`, 9 calls); residual `0.30` accounts for LLM run-to-run stochasticity and `250k TPM` `429` risk. |
| `v040-unseen-subtask-live` | `subtask-dev-check` passes (`reward: 1.0`) and logs at least one live `level="subtask"` record in `v0.4.0` trace JSONL with `policyVersion="0.4.0"`. (`1` if `reward == 1.0` and `subtask >= 1`; `0` otherwise.) | 0.80 | 0.50 | Runs on `google/gemini-3.1-flash-lite` (`200 OK`), uses local bundle setup, and prompt explicitly requests `subtask` `explore`; residual `0.20` covers tool-call formatting errors or `flash-lite` ignoring `subtask`. |

## Calibration Notes & Limitations
- Four events provide limited statistical power for Brier estimation (`1` single resolution flips Brier by `0.25`); score will be reported separately from the historical `0.2742` `v0.3.0` Brier score and compared against the `0.25` uniform reference (`(0.50 - y)^2 = 0.25`).
