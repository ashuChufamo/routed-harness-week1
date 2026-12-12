# Interview Clarifications

Distinguishes strictly between **(A) the original `v0.3.0-frozen` implementation and original Parrot interview answers** (`b38d2b0`) and **(B) subsequent `v0.4.0-post-eval` engineering improvements**. Neither the original code nor the original interview answers are claimed to have contained the `v0.4.0` fixes.

## 1. Switch Economics (`588e550e`, `copier-org__copier-2646`, turn 4)
- **What actually happened in the original interview:** Voice transcription misquoted the dollar amounts as `"0.015"` and `"0.0164"`/`"0.164"` and stated `"without a separate cache write premium"`, which the grader flagged as inconsistent with `src/cost.ts` and `traces/decisions.jsonl`.
- **Exact truth in original `v0.3.0-frozen` (`b38d2b0`):**
  - `src/cost.ts:21-24` **already computed** `cacheWriteCostUsd = (cacheWriteTokens / 1_000_000) * model.cacheWriteUsdPerMillion` on every call.
  - Because Google's catalog entries in `policy/router-policy.json` set `cacheWriteUsdPerMillion: 0.0`, the realized cache-write charge on `588e550e` was `$0.00`, while the actual warm-vs-cold switch cost jump (`~9.6x`) came from losing the 90% cache-read discount (`$0.025/M` on `flash-lite` vs `$1.50/M` uncached input on `gemini-3.5-flash`) plus higher output price (`$9.00/M` vs `$1.50/M`):
    - **Stay (`google/gemini-3.1-flash-lite`, warm `4,049` prefix + `256` new in + `900` out):** `$0.000101 + $0.000064 + $0.001350 = $0.001515225` (`$0.001515`).
    - **Switch (`google/gemini-3.5-flash`, cold `4,305` uncached in + `900` out):** `$0.0064575 + $0.008100 = $0.0145575` (`$0.014557`).
  - Original `v0.3.0` had only one global savings threshold (`minimumSavingsUsdToSwitch = $0.01`, `minimumSavingsRatioToSwitch = 8%`) and did not have an explicit cold-cache preference rule.
- **What `v0.4.0-post-eval` changed afterward:** Added explicit `switchEconomics` (`warm` `$0.01 / 8%` vs `cold` `$0.00 / 2%`, plus `switchingOverheadUsd`), 5 cache state labels, `cold-cache-switch-allowed` vs `cold-cache-stay`, and synthetic non-zero cache-write-premium tests.

## 2. Policy & Engines (`enforceFloors` Allowlist Fallback)
- **Exact truth in original `v0.3.0-frozen` (`b38d2b0`):** `enforceFloors` (`src/router.ts:75-86`) returned `minimumTierModel(policy, policy.floors.defaultMinimumTier)` immediately when `!suggested`, before applying `sensitiveFloor` or `failureFloor`. We discovered and documented this in `REPLAY.md` (`56/87` Candidate 1 diffs) and `KNOWN_GAPS.md` #2 while keeping `v0.3.0-frozen` frozen.
- **What `v0.4.0-post-eval` changed afterward:** Fixed `enforceFloors` in `src/router.ts` and `scripts/replay_policy.py` to compute mandatory `minimumTier` before allowlist fallback, guarded `no-switch-retry` and `step-down-progress-gate` against violating `effectiveMinTier`, and added `assertPolicyInvariants()` across all paths.

## 3. Sub-task Context Isolation (`src/subtask.ts`)
- **What timed out in the original interview:** Parrot asked what a sub-task receives from the parent and what is left out; the 180s timer expired before confirmation.
- **Exact behavior (present in both `v0.3.0` and `v0.4.0`):**
  - **Child receives ONLY** what `buildSubtaskSpecPrompt()` builds from `SubtaskParams`: `title`, `mode` (`explore` | `verify` | `implement`), `targetPaths`, `spec`, and two isolation constraints, spawned in `pi --mode json -p --no-session --no-extensions --tools <modeTools> <prompt>`.
  - **Left out:** ALL parent `messages`, assistant reasoning/thinking blocks, prior tool calls/outputs, and parent session files (`--no-session`).
  - **Usage:** Aggregated from child `message_end` events and added once to parent totals via `pi.appendUsage({ kind: "subagent", ... })`.
  - **New in `v0.4.0`:** Added executable sentinel-isolation tests (`tests/subtask-isolation.test.mjs`) and verified `subtask` live inside Harbor (`subtask-dev-check`, `subtask=1`, `reward=1.0`, `actual=$0.00502`).
