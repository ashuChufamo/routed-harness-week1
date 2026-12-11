# Router policy

Policy file: `policy/router-policy.json`  
Policy version: `0.2.0`

## Purpose

The router may send routine work to a cheaper model and smaller reasoning effort, must keep or step up to stronger models when paths are sensitive or work is failing, and must never hide switches from the engineer. Every rule below maps directly to `src/policy.ts`, `src/router.ts`, and `src/cost.ts`.

## Allowed models

| Provider | Model | Tier | Input / M | Output / M | Cache read / M | Cache write / M | Cache TTL | Role |
|---|---|---:|---:|---:|---:|---:|---:|---|
| OpenAI | `gpt-5.6-sol` | 3 | \$4.00 | \$20.00 | \$0.40 | \$5.00 | 300s | Configuration A baseline and hard debugging |
| Anthropic | `claude-sonnet-5-5` | 2 | \$2.00 | \$10.00 | \$0.10 | \$2.50 | 300s | Middle tier and sensitive-work floor |
| OpenAI | `gpt-5.6-luna` | 1 | \$0.20 | \$1.20 | \$0.02 | \$0.25 | 300s | Configuration B baseline and routine work |

The pool spans two providers (`openai` and `anthropic`), and the strongest model's input rate (\$4.00/M) is 20× the cheapest (\$0.20/M), clearing the 3× requirement. Rates match the catalog embedded in `@earendil-works/pi-ai@1.8.0` (`openai.json` and `anthropic.json`).

## Rules (enforced after the engine's suggestion)

1. **Advisory engines only:** Decision engines (`rules`, `cost-aware-rules`, `hosted-classifier`) suggest a model, thinking level, confidence, and rationale. Policy enforces all constraints afterward.
2. **Allowlist gate (`allowed-model-fallback`):** Any model outside `models` is replaced with the lowest allowed model meeting `defaultMinimumTier`.
3. **Sensitive-path floor (`sensitive-path-floor`):** Work whose messages, tool arguments, or sub-task `targetPaths` match `sensitivePathPatterns` (`payments/`, `auth/`, `security/`) cannot route below tier 2 (`sensitiveMinimumTier: 2`). Task text cannot push a decision below this floor.
4. **Failure step-up floor (`failure-step-up-floor`):** When `failingTests > 0`, `failedCommands >= 2`, `repeatedEditRegions >= 2`, or `turnsWithoutProgress >= 3`, the minimum tier rises to `failedStepUpMinimumTier` (tier 2).
5. **Task cost ceiling (`cost-ceiling-cap`):** `costCeilingUsdPerTask` is \$2.50. Once cumulative task cost (including sub-tasks) reaches \$2.50, non-sensitive calls are capped at the lowest tier meeting `defaultMinimumTier` / `neverBelowTier` (tier 1) with `low` thinking. Sensitive-path floors still take precedence.
6. **Latency guard (`latency-target-guard`):** `latencyTargetMsPerCall` is 90,000 ms (90s). If the previous call exceeded 90s and the current turn is neither sensitive nor failing, `high`/`xhigh`/`max` thinking levels are clamped to `medium` while keeping the same model and prompt cache.
7. **No-switch on retry (`no-switch-retry`):** Because `noSwitchRetry` is `true`, automatic retries stay on the previous/failed model to avoid compounding cache misses.
8. **Step-down rule (`step-down-progress-gate`):** Stepping down to a lower tier is blocked unless at least `requireConsecutiveProgressTurns` (2) consecutive error-free assistant turns have completed since the last failure, or `cost-ceiling-cap` has triggered. The router never steps below `neverBelowTier` (tier 1).
9. **Cache-aware switch gate (`cache-aware-no-switch`):** Before switching models on a session call, the router compares `stayEstimate` (warm if within `cacheLifetimeSeconds` and no compaction occurred) against `switchEstimate` (cold cache). A non-step-up, non-sensitive switch is blocked unless estimated savings are at least `minimumSavingsUsdToSwitch` (\$0.01) **and** `minimumSavingsRatioToSwitch` (8%). Step-ups forced by failure or sensitivity proceed even when single-call switch cost is negative (`+step-up-despite-switch-cost`).
10. **Compaction is a cache reset:** Both `session_compact` events and compaction entries on the session branch mark `compactionSinceLastCall: true`, forcing `cacheWarm: false` on the next stay estimate.
11. **Sub-task routing:** Delegated `subtask` calls start in a fresh context with a written spec and cold cache (`previous` is used only as a baseline for `stayEstimate`), subject to the same floors and cost ceiling.

## Human visibility and control

- `/route [n]` — prints the latest `n` decisions (default 5) with rule fired, cache state, stay vs. selected estimates, actual usage, and rationale.
- `/receipt` — prints the task receipt (decision counts, switches, model mix, actual cost, token split, cache hit rate, and estimated Configuration A cost labelled `[ESTIMATE]`).
- `/routeoff` — disables routing and pins `openai/gpt-5.6-sol` (`medium`).
- `/routeon` — re-enables routing on `router/auto`.
