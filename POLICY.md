# Router policy

Policy file: `policy/router-policy.json`  
Policy version: `0.4.0` *(post-evaluation revision on `v0.4.0-post-eval`; original held-out submission ran frozen `0.3.0`)*

## Purpose

The router may send routine work to a cheaper model and smaller reasoning effort, must keep or step up to stronger models when paths are sensitive or work is failing, must protect Gemini 3 tool-call history from cross-model signature stripping, and must never hide switches from the engineer. Every rule below maps directly to `src/policy.ts`, `src/router.ts`, and `src/cost.ts`.

## Allowed models

| Provider | Model | Tier | Input / M | Output / M | Cache read / M | Cache write / M | Cache TTL | Role |
|---|---|---:|---:|---:|---:|---:|---:|---|
| Google | `gemini-3.5-flash` | 3 | \$1.50 | \$9.00 | \$0.15 | \$0.00 | 300s | Configuration A baseline and hard debugging |
| Google | `gemini-3.8-flash` | 2 | \$0.75 | \$3.75 | \$0.075 | \$0.00 | 300s | Paid middle tier |
| OpenRouter | `nvidia/nemotron-3-ultra-550b-a5b:free` | 2 | \$0.00 | \$0.00 | \$0.00 | \$0.00 | 300s | Free-tier 550B reasoning / compatible tier-2 fallback (50 req/day gateway limit) |
| Google | `gemini-3.1-flash-lite` | 1 | \$0.25 | \$1.50 | \$0.025 | \$0.00 | 300s | Cheap routine work (Configuration B paid baseline) |

The pool spans two live providers (`google` and `openrouter`) with a **6×** paid input-price spread (`$1.50/M` vs `$0.25/M`). Rates match `@earendil-works/pi-ai@1.8.0`.

## Rules (enforced after the engine's suggestion, verified by `assertPolicyInvariants`)

1. **Advisory engines only:** Decision engines (`rules`, `cost-aware-rules`, `hosted-classifier`) suggest a model, thinking level, confidence, and rationale. Policy computes mandatory constraints and enforces invariants afterward.
2. **Allowlist + mandatory floor gate (`allowed-model-fallback`, `sensitive-path-floor`, `failure-step-up-floor`):** Mandatory minimum tier (`max(defaultMinimumTier=1, neverBelowTier=1, sensitive ? sensitiveMinimumTier=2 : 0, failing ? failedStepUpMinimumTier=2 : 0)`) is computed **before** replacing unknown/removed models or checking suggested tiers. Sensitive patterns match `payments/`, `auth/`, and `security/`. No engine text or unlisted suggestion can fall below mandatory floors.
3. **Task cost ceiling (`cost-ceiling-cap`):** `costCeilingUsdPerTask` is \$2.50. Once cumulative task cost (including sub-tasks) reaches \$2.50, non-sensitive calls cap at `hardBaseFloor` (`defaultMinimumTier`, tier 1) with `low` thinking. Sensitive-path floors (`tier >= 2`) take precedence.
4. **Latency guard (`latency-target-guard`):** `latencyTargetMsPerCall` is 90,000 ms (90s). If the previous call exceeded 90s and the current turn is neither sensitive nor failing, `high`/`xhigh`/`max` thinking clamps to `medium` while keeping the same model and cache.
5. **Floor-safe sticky retry (`no-switch-retry`) and step-down gate (`step-down-progress-gate`):** Automatic retries stay on `previous` **only if** `previous` is allowlisted and satisfies `effectiveMinTier`; otherwise mandatory floors override. Stepping down requires `consecutiveProgressTurns >= 2` (unless `cost-ceiling-cap` triggered) and `previous` meeting `effectiveMinTier`.
6. **Gemini context compatibility guard (`compatibilityGuard`):** In `@earendil-works/pi-ai@1.8.0`, switching across distinct Google model IDs after `toolCall` turns strips `thoughtSignature` (`transform-messages.js:116-118`, `google-shared.js:232,272`), causing Gemini 3 HTTP 400 failures. If a session candidate targets Google Gemini 3+ with prior `toolCall` blocks from a different model or lacking signatures, `v0.4.0` stays on a compatible floor-compliant `previous` model or selects an eligible compatible alternative (`openrouter` tier 2), failing explicitly (`PolicyViolationError`, `policy-no-eligible-model`) if none exists—never fabricating signatures or dropping floors.
7. **Warm-cache and cold-cache switch economics (`switchEconomics`):**
   - **Cache states distinguished:** `initial` (no prior call or sub-task), `warm` (same model within `cacheLifetimeSeconds` and no compaction), `expired` (`elapsed >= cacheLifetimeSeconds`), `compacted` (post-compaction reset), and `cross-provider` (provider boundary reset).
   - **Warm-cache gate (`cache-aware-no-switch`):** Non-escalation switches while staying is warm require estimated savings `>= $0.01` (`warmMinimumSavingsUsd`) **and** `>= 8%` (`warmMinimumSavingsRatio`) after adding `switchingOverheadUsd`.
   - **Cold-cache gate (`cold-cache-switch-allowed` vs `cold-cache-stay`):** When the current stay cache is already cold (`expired` or `compacted`), staying also pays full uncached input + cache write, so switches require only `>= $0.00` (`coldMinimumSavingsUsd`) and `>= 2%` (`coldMinimumSavingsRatio`)—avoiding arbitrary zero-benefit churn (`cold-cache-stay`) while enabling cheaper transitions once warm savings no longer exist.
   - **Forced escalation:** Mandatory step-ups proceed despite negative single-call economics (`+step-up-despite-switch-cost` when warm, `+cold-cache-escalation` when cold).
8. **Final invariant check (`assertPolicyInvariants`):** Rejects any outcome not in `policy.models`, below `effectiveMinTier`, violating `sensitiveMinimumTier`, or incompatible with historical tool signatures. Every blocked decision (`ROUTER_VERSION = 0.4.1`) logs `taskOutcome: "blocked"`, `blockedReason`, `violatedConstraints`, and per-candidate `rejectedCandidates`, preventing provider/subtask execution while preserving conversation history.

## Human visibility and control

- `/route [n]` — prints the latest `n` decisions (rule, `cacheState.state`, stay vs. switch estimates, actuals, rationale).
- `/receipt` — prints model mix, cost, cache hit rate, and Configuration A cost labelled `[ESTIMATE]`.
- `/routeoff` / `/routeon` — disables routing to pinned `google/gemini-3.5-flash` (`medium`) or re-enables `router/auto`.
