# Routed Harness Week 1

Model-routing plugin for Pi (`@earendil-works/pi-coding-agent@1.8.0`) built for Copperline (TRP2 Week 1).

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
PYTHONPATH=. harbor run -d swe-rebench/swe-rebench-leaderboard $(printf ' -i swe-rebench/%s' $(cat HELDOUT.md)) -n 1 -a adapters.routed_pi:RoutedPi --ak engine=rules --ak max_turns=35 -m google/gemini-3.5-flash --extra-docker-compose scripts/docker-compose.dns.yaml -o runs/Best
```

See `RESULTS.md`, `FAILURES.md`, `REPLAY.md`, `CLAIMS.md`, `KNOWN_GAPS.md`, and `MEMO.md` for the completed `HELDOUT.md` evaluation across all 5 SWE-rebench tasks.

## Local Verification Commands

```bash
npm run check           # TypeScript check (tsc --noEmit)
npm run smoke           # Deterministic router smoke checks
npm test                # Unit, injection, cache/compaction, subtask & receipt tests (8/8)
npm run test:midrun     # Controlled Pi 1.8.0 AgentSession mid-run setModel() & extension test
npm run validate:traces # JSONL trace schema validation
npm run evaluate        # Parse runs/ and traces/ into evaluation summary
npm run replay          # Replay policy changes against recorded traces
```

## Credits & Attribution

- **Adapted / informed by third-party code:**
  - `@earendil-works/pi-coding-agent@1.8.0` `examples/extensions/jev-router.ts`: pattern for `pi.registerVirtualModel` and `request.reason` / `request.previous` / `request.failed`.
  - `@earendil-works/pi-coding-agent@1.8.0` `examples/extensions/subagent/index.ts`: pattern for spawning isolated `pi --mode json -p --no-session` child processes and aggregating assistant `message_end` usage.
  - `harbor==0.28.0` `harbor/agents/installed/pi.py` (`Pi`): parent class extended by `adapters/routed_pi.py` (`RoutedPi`).
- **Our implementation:**
  - `policy/router-policy.json`, `POLICY.md`, `src/policy.ts`: declarative policy data, 2-provider & 3× price-spread validation, and floor/ceiling/latency definitions.
  - `src/engines/{rules,costAware,classifier}.ts`: swappable advisory engines behind `DecisionEngine`.
  - `src/features.ts`, `src/cost.ts`, `src/router.ts`: session & tool-call feature extraction, switch-cost estimation, compaction cache-reset tracking, post-engine policy enforcement, and JSONL decision tracing.
  - `src/subtask.ts`, `src/receipt.ts`, `src/index.ts`: Level-2 spec-isolated `subtask` routing with `pi.appendUsage`, `/route`, `/receipt`, `/routeoff`, `/routeon`, and Configuration A receipt estimates.
  - `adapters/routed_pi.py`: `RoutedPi` Harbor adapter.
  - `scripts/`: `smoke-router.cjs`, `test-midrun-model-change.mjs`, `validate_traces.py`, `evaluate_runs.py`, `replay_policy.py`.
