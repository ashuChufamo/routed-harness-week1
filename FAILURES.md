# Failures and Calibration

## 1. Historical Predictions vs. Realized Outcomes (Frozen `v0.3.0` Brier Score)

Evaluation of the **3 admitted Sim Hours scenarios** committed in [PREDICTIONS.md](PREDICTIONS.md) (`6001e3c`, before any held-out run) against `runs/` and `traces/decisions.jsonl` (unchanged and never retroactively modified):

| Scenario ID | Predicted $p$ | Observed? ($y$) | $(p - y)^2$ | Evidence from Held-Out Runs & Traces |
|---|---:|---:|---:|---|
| `copperline-429-storm` | 0.70 | Yes (`1`) | 0.0900 | `Config Best` `hermes-webui-330_interface` hit OpenRouter's `50 req/day` free-tier limit at decisions 25–28 (`ea34c605`, `0644d825`, `6de53d27`, `no-switch-retry`, `outcome=error`) after `ytmusicapi` consumed 35 OpenRouter calls; `Config A` also hit `429` (`5 RPM` / `20 RPD`) across 4 tasks + `503` (×7) & `429` on `fusesoc`, and `Config B` hit `250k TPM` `429` on 3 tasks. |
| `copperline-router-release` | 0.15 | Yes (`1`) | 0.7225 | On `copier-org__copier-2646` decision `588e550e` (turn 5), `Best` switched mid-session `google/gemini-3.1-flash-lite -> google/gemini-3.5-flash` (`engine-suggestion-allowed+step-up-despite-switch-cost`) and immediately crashed the task with Gemini HTTP 400 (`Function call is missing a thought_signature in functionCall parts`), matching the residual risk noted in `PREDICTIONS.md` ("unexpected Pi message shape in a container"). |
| `copperline-stale-key` | 0.10 | No (`0`) | 0.0100 | `adapters/routed_pi.py` injects fresh env credentials per short-lived container; zero stale-key failures occurred across all `15` held-out trials (Key 2's `429` on `Config A` `fusesoc` was an initial zero-quota project limit, not mid-run key rotation). |

$$\text{Historical Brier Score} = \frac{1}{3}\sum_{i=1}^{3}(p_i - y_i)^2 = \frac{0.0900 + 0.7225 + 0.0100}{3} = \frac{0.8225}{3} = 0.2742$$

## 2. Every Failure Observed in Frozen Held-Out Runs (`v0.3.0`)

1. **Cross-model `thought_signature` HTTP 400 (`Best`, `copier-org__copier-2646`, `588e550e`)** -> matches `copperline-router-release`: Turn 5 stepped up from `google/gemini-3.1-flash-lite` to `google/gemini-3.5-flash`; Pi `1.8.0` stripped `thoughtSignature` across model boundaries (`transform-messages.js:116-118`), and Gemini rejected historical `functionCall` parts.
2. **Gateway daily request exhaustion (`Best`, `nesquena__hermes-webui-330_interface`, `ea34c605`/`0644d825`/`6de53d27`)** -> matches `copperline-429-storm`: Switching to `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` exhausted OpenRouter's `50 req/day` free allowance after `ytmusicapi`'s 35 calls, causing `no-switch-retry` terminal errors on decisions 25–28.
3. **Sensitive floor lock-in + turn cap (`Best`, `sigma67__ytmusicapi-909_interface`, `d5b3b5b2`–turn 36)** -> no Sim Hours match: `ytmusicapi` matched `auth` sensitive rules at decision 2, switching to `nemotron-3-ultra:free` (`tier 2`); `sensitiveMinimumTier=2` prevented stepping down for 35 turns until Harbor's `max_turns=35` aborted without passing verifier tests.
4. **Transient API `ETIMEDOUT` (`Best`, `pyinfra-dev__pyinfra-1679_interface`, `99f58832` -> `3a8863f6`)** -> transient network drop recovered by `no-switch-retry` on decision 2; task still scored `0.0` at verifier stop.
5. **Quota / high-demand exhaustion in baselines (`A` and `B`)** -> matches `copperline-429-storm`: `A` hit `429` (`5 RPM` on `copier`, `20 RPD` on `pyinfra`/`ytmusicapi`/`hermes`) and `503` (×7) + `429` on `fusesoc`; `B` hit `250k TPM` `429` on `copier`, `fusesoc` (still passed), and `pyinfra`.
6. **Pre-fix container setup failures (retried cleanly):** Initial runs hit container DNS timeouts (`10.130.196.28` / `1.1.1.1`), `AgentSetupTimeoutError` at `360s`, and GitHub `git clone nvm` `curl 56` resets; resolved outside `src/`/`policy/` via `scripts/docker-compose.dns.yaml` and `/tmp/pi-nvm-bundle.tar.gz` in `adapters/routed_pi.py` (see `KNOWN_GAPS.md`).

---

## 3. Calibration Postmortem (Why `0.2742` Happened)

1. **Why `copperline-router-release` (`0.15 -> 1`, `87.8%` of total Brier penalty) was underpredicted:** Confidence in `0.15` relied on unit tests and deterministic smoke tests rather than live cross-model switching inside the Gemini 3 API contract.
2. **Why mocked model-switch tests were insufficient:** `scripts/test-midrun-model-change.mjs` proved `pi.setModel()` switches the next LLM call using `fauxProvider`, and `smoke-artifacts/` stayed on `google/gemini-3.1-flash-lite` throughout. Neither test sent an assistant `toolCall` turn with `provider="google"` and `model="gemini-3.1-flash-lite"` followed by a mid-session switch to `google/gemini-3.5-flash` through `@earendil-works/pi-ai@1.8.0`'s `transform-messages.js`, which explicitly runs `delete normalizedToolCall.thoughtSignature` whenever `!isSameModel`.
3. **Assumptions that lacked live evidence in `v0.3.0`:** (a) assuming intra-provider Google switches preserve `functionCall` replay compatibility; (b) assuming OpenRouter `50 req/day` free allowance would tolerate `ytmusicapi` + `hermes-webui` back to back; (c) assuming Level-2 `subtask` isolation worked end to end in live Harbor containers without running a live `subtask`-spawning task (`subtask = 0` in `traces/decisions.jsonl`).
4. **How future forecasts incorporate integration risk:** `PREDICTIONS_V040.md` was committed **before** executing `v0.4.0` containers (`ca920b2`), ran live quota probes (`/api/v1/key` and Gemini endpoint checks) prior to predicting, paired code changes with realistic regression fixtures (`tests/gemini-compat.test.mjs`, `tests/subtask-isolation.test.mjs`), and evaluated against a uniform `0.50` baseline.
5. **Statistical power of `n=3` (and `n=4`):** With `n=3`, one unexpected event adds `0.3333` max to the Brier score (`(0.15 - 1)^2 / 3 = 0.2408`), making `n=3` or `n=4` too small to draw general calibration conclusions beyond tracking specific pre-registered hypotheses.

---

## 4. Post-Evaluation `v0.4.0` Runs (`evaluations/v0.4.0/`)

Separately evaluated on branch `v0.4.0-post-eval` (`69` regression calls across `HELDOUT.md` + `6` unseen `subtask-dev-check` calls, see `RESULTS_V040.md`):

- **Eliminated failure:** **`0`** Gemini HTTP 400 `thought_signature` errors across all `75` `v0.4.0` calls (`compatibilityGuard` blocked intra-Gemini-3 escalation `16` times across `copier`, `hermes-webui`, `fusesoc`, `pyinfra`).
- **Remaining observed failures (`v0.4.0` regression):**
  - `provider_quota_failure`: All `5` tasks hit `429: free-models-per-day` on OpenRouter (`20/20` escalated/retry calls failed with `cost=$0`, matching pre-run `51/50` probe).
  - `model_failure`: `copier`, `hermes-webui`, `pyinfra`, and `ytmusicapi` scored `0.0` without escalation capacity (`fusesoc` passed `1.0`).
  - `routing_failure`, `infrastructure_failure`, `verifier_failure`: **`0`**.
- **Prospective Brier Score (`PREDICTIONS_V040.md`, strictly separate from `0.2742`):** `0.0366` across 4 pre-registered events (`v040-copier-compat-guard` `0.90->1`, `v040-quota-429-on-escalated` `0.92->1`, `v040-fusesoc-regression-pass` `0.70->1`, `v040-unseen-subtask-live` `0.80->1`), vs. `0.2500` uniform reference.
