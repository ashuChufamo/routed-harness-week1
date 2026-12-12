# Failures and Calibration

## Predictions vs. Realized Outcomes (Brier Score)

Evaluation of the **3 admitted Sim Hours scenarios** committed in [PREDICTIONS.md](PREDICTIONS.md) (`6001e3c`, before any held-out run) against the held-out `runs/` and `traces/decisions.jsonl`:

| Scenario ID | Predicted $p$ | Observed? ($y$) | $(p - y)^2$ | Evidence from Held-Out Runs & Traces |
|---|---:|---:|---:|---|
| `copperline-429-storm` | 0.70 | Yes (`1`) | 0.0900 | `Config Best` `hermes-webui-330_interface` hit OpenRouter's `50 req/day` free-tier limit at decisions 25–28 (`ea34c605`, `0644d825`, `6de53d27`, `no-switch-retry`, `outcome=error`) after `ytmusicapi` consumed 35 OpenRouter calls; `Config A` also hit `429` (`5 RPM` / `20 RPD`) across 4 tasks + `503` (×7) & `429` on `fusesoc`, and `Config B` hit `250k TPM` `429` on 3 tasks. |
| `copperline-router-release` | 0.15 | Yes (`1`) | 0.7225 | On `copier-org__copier-2646` decision `588e550e` (turn 5), `Best` switched mid-session `google/gemini-3.1-flash-lite -> google/gemini-3.5-flash` (`engine-suggestion-allowed+step-up-despite-switch-cost`) and immediately crashed the task with Gemini HTTP 400 (`Function call is missing a thought_signature in functionCall parts`), matching the residual risk noted in `PREDICTIONS.md` ("unexpected Pi message shape in a container"). |
| `copperline-stale-key` | 0.10 | No (`0`) | 0.0100 | `adapters/routed_pi.py` injects fresh env credentials per short-lived container; zero stale-key failures occurred across all `15` held-out trials (Key 2's `429` on `Config A` `fusesoc` was an initial zero-quota project limit, not mid-run key rotation). |

$$\text{Brier Score} = \frac{1}{3}\sum_{i=1}^{3}(p_i - y_i)^2 = \frac{0.0900 + 0.7225 + 0.0100}{3} = \frac{0.8225}{3} = 0.2742$$

### Why the Misses / Score Happened
- **`copperline-router-release` (`0.15 -> 1`, squared error `0.7225`):** Dominated the Brier score (`87.8%` of total penalty). Unit and smoke tests (`test-midrun-model-change.mjs` with `fauxProvider` and `smoke-artifacts/runs-smoke` staying on `gemini-3.1-flash-lite`) never exercised a live mid-session Gemini 3 low-to-high model switch with prior `toolUse` turns, so cross-model `thought_signature` preservation was missed in the `0.15` prior.
- **`copperline-429-storm` (`0.70 -> 1`):** Properly anticipated high throttling probability under shared free-tier quotas across sequential multi-turn trials (`50 req/day` OpenRouter shared across `ytmusicapi` + `hermes-webui`; `20 RPD / 5 RPM` on Google `gemini-3.5-flash`).

## Every Failure Observed in Held-Out Runs

1. **Cross-model `thought_signature` HTTP 400 (`Best`, `copier-org__copier-2646`, `588e550e`)** -> matches `copperline-router-release`: Turn 5 stepped up from `google/gemini-3.1-flash-lite` to `google/gemini-3.5-flash`; Gemini rejected historical `functionCall` parts missing `thought_signature`.
2. **Gateway daily request exhaustion (`Best`, `nesquena__hermes-webui-330_interface`, `ea34c605`/`0644d825`/`6de53d27`)** -> matches `copperline-429-storm`: Switching to `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` exhausted OpenRouter's `50 req/day` free allowance after `ytmusicapi`'s 35 calls, causing `no-switch-retry` terminal errors on decisions 25–28.
3. **Sensitive floor lock-in + turn cap (`Best`, `sigma67__ytmusicapi-909_interface`, `d5b3b5b2`–turn 36)** -> no Sim Hours match: `ytmusicapi` matched `auth` sensitive rules at decision 2, switching to `nemotron-3-ultra:free` (`tier 2`); the `sensitiveMinimumTier=2` floor prevented stepping down for all 35 remaining turns until Harbor's `max_turns=35` aborted without passing verifier tests.
4. **Transient API `ETIMEDOUT` (`Best`, `pyinfra-dev__pyinfra-1679_interface`, `99f58832` -> `3a8863f6`)** -> transient network drop recovered by `no-switch-retry` on decision 2; task still scored `0.0` at verifier stop.
5. **Quota / high-demand exhaustion in baselines (`A` and `B`)** -> matches `copperline-429-storm`: `A` hit `429` (`5 RPM` on `copier`, `20 RPD` on `pyinfra`/`ytmusicapi`/`hermes`) and `503` (×7) + `429` on `fusesoc`; `B` hit `250k TPM` `429` on `copier`, `fusesoc` (still passed), and `pyinfra`.
6. **Pre-fix container setup failures (retried cleanly):** Initial runs hit `10.130.196.28` / `1.1.1.1` container DNS timeouts, `AgentSetupTimeoutError` at `360s`, and GitHub `git clone nvm` `curl 56` resets; resolved outside `src/`/`policy/` via `scripts/docker-compose.dns.yaml` and `/tmp/pi-nvm-bundle.tar.gz` in `adapters/routed_pi.py` (see `KNOWN_GAPS.md`).
