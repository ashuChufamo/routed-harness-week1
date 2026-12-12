# Policy Replay

Offline policy replay using `scripts/replay_policy.py` against all **`87`** held-out decision records in `traces/decisions.jsonl`.

## 1. Baseline Equivalence Check (`policy/router-policy.json` `v0.3.0`)

Command:
```bash
python3 scripts/replay_policy.py --traces traces/decisions.jsonl --policy policy/router-policy.json
```
Observed output:
- `total`: `87`
- `changed`: `0`
- Confirms 100% deterministic parity between live containerized Harbor execution and offline policy replay.

## 2. Candidate Policy 1 — Remove Free OpenRouter Tier & Raise Failure Floor (`v0.4.0-no-openrouter-free`)

**Policy change:** Remove `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` from `models` (avoiding OpenRouter's `50 req/day` free-tier limit and `5192 ms` gateway latency) and set `floors.failedStepUpMinimumTier = 3`.

- **Pre-replay prediction:** Sensitive turns on `hermes-webui` (`21` calls) and `ytmusicapi` (`35` calls) would be rerouted via `allowed-model-fallback` + `sensitive-path-floor` to `google/gemini-3.8-flash` (`tier 2`), changing `56/87` decisions.
- **Actual `replay_policy.py` result:** `total = 87`, `changed = 56`, **but** all `56` rerouted to **`google/gemini-3.1-flash-lite` (`tier 1`)** under `allowed-model-fallback` (`replayedRule: "allowed-model-fallback"`), bypassing `sensitiveMinimumTier = 2`!
- **Root cause found by replay:** Both `src/router.ts:75-86` (`enforceFloors`) and `scripts/replay_policy.py:39-44` return `minimumTierModel(policy, policy.floors.defaultMinimumTier)` immediately when `!suggested` (model absent from allowlist) instead of applying `Math.max(defaultMinimumTier, sensitiveFloor, failureFloor)` after allowlist fallback. Disclosed in `KNOWN_GAPS.md` before modifying any frozen code.

## 3. Candidate Policy 2 — Tight Cost Ceiling & Faster Step-Down (`v0.4.0-tight-ceiling`)

**Policy change:** Lower `costCeilingUsdPerTask` from `$2.50` to `$0.01` and lower `stepDown.requireConsecutiveProgressTurns` from `2` to `1`.

- **Pre-replay prediction:** Tasks exceeding `$0.01` (`pyinfra` at `$0.0311`, `fusesoc` at `$0.0216`, `hermes-webui` at `$0.0160`) might trigger `cost-ceiling-cap` or faster step-down on later turns.
- **Actual `replay_policy.py` result:** `total = 87`, `changed = 0`, `diffs = []`.
- **Explanation from traces:** `pyinfra` crossed `$0.01` at turn 6 (`$0.0144`), where `rules` had already chosen tier-1 `gemini-3.1-flash-lite`; `fusesoc` remained on tier-1 `flash-lite` throughout; and `hermes-webui` (`$0.0160`) had `sensitive = true`, which `cost-ceiling-cap` explicitly preserves above `sensitiveMinimumTier`.
