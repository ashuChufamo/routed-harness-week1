# Routed Harness Week 1

Model-routing plugin for Pi (`@earendil-works/pi-coding-agent@1.8.0`) built for Copperline (TRP2 Week 1).

Branch `v0.4.0-post-eval` preserves the frozen Week 1 submission (`main` / tag `v0.3.0-frozen` at `5a43fe3`, `HELDOUT.md`, `PREDICTIONS.md`, `RESULTS.md`, `runs/{A,B,Best}/`, `traces/decisions.jsonl`) unchanged while adding `v0.4.0` engineering fixes, validators, and separate post-evaluation experiments under `evaluations/v0.4.0/`.

## Pinned Platform & Versions

- **Pi:** `@earendil-works/pi-coding-agent@1.8.0` (`@earendil-works/pi-ai@1.8.0`)
- **Harbor:** `harbor==0.28.0`
- **Agent adapters:**
  - Baselines A & B: Harbor built-in `pi` adapter (`harbor.agents.installed.pi:Pi`, `agent_version=1.8.0`); `adapters.routed_pi:PinnedPi` was used for the `olofk__fusesoc-776_interface` Config A retry to unpack a host-cached `nvm + node 22 + pi@1.8.0` bundle while delegating `run()` verbatim to `Pi`
  - Routed Best: custom subclass `adapters.routed_pi:RoutedPi` (extends `harbor.agents.installed.pi:Pi` to mount `src/` + `policy/`, pass `--extension /opt/routed-harness/src/index.ts`, select `router/auto`, forward multi-provider keys, and write `routed-harness/decisions.jsonl` into Harbor's agent logs)
- **Runtime:** Node `v24.22.0`, Python `3.12.3`, Docker `29.10.1`

## Install into Pinned Pi

```bash
npm ci && npx pi -e ./src/index.ts --model router/auto
```

Select an engine with `ROUTED_HARNESS_ENGINE=rules` (default), `cost-aware-rules`, or `hosted-classifier`.

## Run a Configuration through Harbor on Task IDs

From `routed-harness-week1/` with provider keys exported (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`):

```bash
# Single command to run A, B, and Best on HELDOUT.md and generate traces/ + RESULTS.md:
./scripts/run_eval.sh HELDOUT.md

# Or run an individual configuration directly:
# Config A (strongest pinned model): -a pi --ak version=1.8.0 -m google/gemini-3.5-flash
# Config B (cheapest pinned paid):   -a pi --ak version=1.8.0 -m google/gemini-3.1-flash-lite
# Config Best (routed-pi plugin):    -a adapters.routed_pi:RoutedPi --ak engine=rules -m google/gemini-3.5-flash
PYTHONPATH=. harbor run -d swe-rebench/swe-rebench-leaderboard $(printf ' -i swe-rebench/%s' $(cat HELDOUT.md)) -n 1 -a adapters.routed_pi:RoutedPi --ak engine=rules --ak max_turns=35 -m google/gemini-3.5-flash --extra-docker-compose scripts/docker-compose.dns.yaml -o evaluations/v0.4.0/runs/regression
```

- **Frozen historical `v0.3.0` evaluation (`n=5` held-out):** `RESULTS.md`, `runs/{A,B,Best}`, `traces/decisions.jsonl`, `PREDICTIONS.md`, `FAILURES.md`.
- **Post-evaluation `v0.4.0` / `v0.4.1-remediation` verification & audits:** `RESULTS_V040.md`, `evaluations/v0.4.0/`, `PREDICTIONS_V040.md`, `SUBMISSION_VERSION_AUDIT.md`, `GRADING_REMEDIATION.md`, `POLICY_ENFORCEMENT_MAP.md`, `CALIBRATION_AUDIT.md`, `REGRESSION_REPORT.md`, `FINAL_RUBRIC_AUDIT.md`, `INTERVIEW_SOURCE_OF_TRUTH.md`, `SUBMISSION_READINESS.md`.

## Local Verification Commands

```bash
npm run check                                           # TypeScript check (tsc --noEmit)
npm run smoke                                           # Deterministic router smoke checks (5/5)
npm test                                                # Unit, policy-invariant, switch-economics, Gemini compat, isolation & validators tests (30/30)
npm run test:midrun                                     # Controlled Pi 1.8.0 AgentSession mid-run setModel() & extension test
python3 scripts/validate_traces.py traces/decisions.jsonl
python3 scripts/validate_results.py                     # Validate HELDOUT.md vs runs/{A,B,Best} vs RESULTS.md vs traces/decisions.jsonl
python3 scripts/validate_claims.py                      # Validate CLAIMS.md, Brier math, and git preregistration order
npm run evaluate                                        # Strict HELDOUT.md validation + summary metrics
npm run replay                                          # Replay policy changes against recorded traces (--mode v03 / v04)
```

## Credits & Attribution

- **Adapted / informed by third-party code:**
  - `@earendil-works/pi-coding-agent@1.8.0` `examples/extensions/jev-router.ts`: pattern for `pi.registerVirtualModel` and `request.reason` / `request.previous` / `request.failed`.
  - `@earendil-works/pi-coding-agent@1.8.0` `examples/extensions/subagent/index.ts`: pattern for spawning isolated `pi --mode json -p --no-session` child processes and aggregating assistant `message_end` usage.
  - `harbor==0.28.0` `harbor/agents/installed/pi.py` (`Pi`): parent class extended by `adapters/routed_pi.py` (`RoutedPi`).
- **Our implementation:**
  - `policy/router-policy.json`, `POLICY.md`, `src/policy.ts`: declarative policy data (`0.4.0`), 2-provider & 3× price-spread validation, warm/cold `switchEconomics`, and floor/ceiling/latency definitions.
  - `src/engines/{rules,costAware,classifier}.ts`: swappable advisory engines behind `DecisionEngine`.
  - `src/features.ts`, `src/cost.ts`, `src/router.ts`: session & `toolCallHistoryModels` feature extraction, warm/cold/cache-write switch-cost estimation, compaction cache-reset tracking, mandatory floor + `PolicyViolationError` + Gemini `compatibilityGuard` enforcement, and JSONL decision tracing.
  - `src/subtask.ts`, `src/receipt.ts`, `src/index.ts`: Level-2 spec-isolated `subtask` routing with `pi.appendUsage`, `/route`, `/receipt`, `/routeoff`, `/routeon`, and Configuration A receipt estimates.
  - `adapters/routed_pi.py`: `RoutedPi` and `PinnedPi` Harbor adapters.
  - `scripts/`: `smoke-router.cjs`, `test-midrun-model-change.mjs`, `validate_traces.py`, `validate_results.py`, `evaluate_runs.py`, `replay_policy.py`.
