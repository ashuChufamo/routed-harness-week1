# Routed Harness Design

Pinned platform: `@earendil-works/pi-coding-agent@1.8.0` (`@earendil-works/pi-ai@1.8.0`), `harbor==0.28.0` (`adapters.routed_pi:RoutedPi` extending `harbor.agents.installed.pi:Pi`), Node `v24.22.0`, Docker `29.10.1`.

## 1. Engines and Shared Interface

All decision engines implement one interface (`DecisionEngine` in `src/types.ts`):

- `suggest(input: EngineInput) -> EngineSuggestion`: returns `{ provider, modelId, thinkingLevel, confidence, rationale, signals }`.
- `EngineInput` provides `level` (`session` | `subtask`), `reason`, extracted `SessionFeatures` (turn count, failed commands, failing tests, repeated edit regions, `turnsWithoutProgress`, `consecutiveProgressTurns`, `sensitiveMatches`, `compactionCount`, measured/estimated prefix tokens, cumulative cost, last duration), `previous`, `failed`, `subtask`, and `policy`.

Three engines sit behind `ROUTED_HARNESS_ENGINE` without modifying policy code:

1. `rules` (`src/engines/rules.ts`, no LLM): deterministic session-feature rules (sensitive floor, failure/loop step-up, large-spec tier 2, explore sub-tasks and routine work on tier 1).
2. `cost-aware-rules` (`src/engines/costAware.ts`, no LLM): higher thresholds before stepping up from tier 1.
3. `hosted-classifier` (`src/engines/classifier.ts`): calls a configured OpenAI-compatible decision endpoint when `ROUTED_HARNESS_DECISION_URL` + `ROUTED_HARNESS_DECISION_KEY` are set, falling back to `rules` if unconfigured or unreachable.

## 2. Policy Boundary

`policy/router-policy.json` (`v0.3.0`) is pure data, mirrored 1:1 in `POLICY.md`. The active two-provider pool (`google` + `openrouter`) pairs `google/gemini-3.5-flash` (\$1.50/\$9.00, tier 3), `google/gemini-3.8-flash` (\$0.75/\$3.75, tier 2), `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (\$0/\$0, tier 2, 50 req/day gateway limit), and `google/gemini-3.1-flash-lite` (\$0.25/\$1.50, tier 1). Policy checks in `src/router.ts` always execute **after** the engine returns:

- allowlist check (`allowed-model-fallback`)
- minimum tier floors (`sensitive-path-floor`, `failure-step-up-floor`, `default-floor`) — engine output can raise tiers, never push below a floor
- task cost ceiling (`cost-ceiling-cap` at \$2.50 non-sensitive) and latency guard (`latency-target-guard` > 90s)
- sticky retry (`no-switch-retry`) and step-down gate (`step-down-progress-gate`, requiring 2 consecutive clean turns)
- cache-aware switch economics (`cache-aware-no-switch`)

## 3. Two Levels of Routing and Context Scope

1. **Level 1 — Per-request session routing (`router/auto` in `src/index.ts`, `src/router.ts`):**
   - *Context received:* Pi's normal session prompt, tool declarations, and branch history (untouched—the plugin never rewrites the request prefix).
   - *Cost:* Uses warm cache on the prior physical model when within `cacheLifetimeSeconds` and no compaction occurred; switches pay cold-cache write rates.
2. **Level 2 — Sub-task routing (`subtask` tool in `src/subtask.ts`, adapted from Pi's `subagent` example):**
   - *Context received:* Only a self-contained written spec (`title`, `mode`, `targetPaths`, `spec`, constraints)—zero parent conversation history.
   - *Execution & cost:* Routed via shared `evaluateDecision(..., level="subtask")` with cold-start assumptions; runs in an isolated `pi --mode json -p --no-session --no-extensions` child process (read-only tools for `explore` mode); child token/cost totals are appended back to the parent session via `pi.appendUsage({ kind: "subagent", ... })`.

## 4. Switch-Cost Model & Compaction Handling

Before every routing choice, `estimateCallCost()` (`src/cost.ts`) estimates both `stayEstimate` (warm if `previous` exists, `elapsed < cacheLifetimeSeconds * 1000`, and `!compactionSinceLastCall`) and `switchEstimate` (cold cache). Prefix size uses the latest provider-reported prompt tokens (`input + cacheRead + cacheWrite`) when available, falling back to `chars / 4`. Non-step-up switches are blocked unless estimated savings clear both `$0.01` and `8%`. Estimates are logged pre-call and joined in `message_end` with `actualUsage` in `traces/decisions.jsonl`.

**What a switch loses:** (a) provider prompt-cache prefix continuity (forcing full uncached/cache-write billing on the target model), (b) other-model thinking blocks, which Pi drops/strips across model boundaries, and (c) provider-specific reasoning signatures/tool formatting state. Changing thinking level on the *same* model keeps the model identity intact and avoids a cross-model cache rebuild.

**Compaction handling:** Both Pi's `session_compact` event and `compaction` entries on `ctx.sessionManager.getBranch()` set `compactionSinceLastCall: true`, forcing `cacheWarm: false` so post-compaction calls price staying and switching on equal cold-cache footing.

## 5. Mid-Run Model-Change Finding (`@earendil-works/pi-coding-agent@1.8.0`)

- **Method:** `scripts/test-midrun-model-change.mjs` creates a real Pi `AgentSession` (`createAgentSession`) backed by `@earendil-works/pi-ai`'s `createFauxCore` provider and executes two live loop checks:
  1. Starting on `openai/gpt-5.6-sol`, calling `await pi.setModel(luna)` inside `tool_execution_end` after a `bash` tool call, and observing which `model.id` `streamSimple` receives on the very next tool-continuation LLM call.
  2. Loading `src/index.ts` via `DefaultResourceLoader` (`router/auto`), running a routine prompt with a `bash` tool call followed by a `src/payments/auth.ts` prompt, and validating the emitted JSONL trace (`smoke-artifacts/smoke-extension.jsonl`).
- **Result (`smoke-artifacts/midrun-experiment.json`):** `pi.setModel()` updates `agent.state.model` immediately (`agent-session.js:2155`), so the **very next LLM call in the same turn** dispatched to `google/gemini-3.1-flash-lite` (`switchedImmediatelyOnNextCall: true`). Under `router/auto`, routine turns dispatched to `google/gemini-3.1-flash-lite` (recording `cacheRead: 1555` on continuation), and the sensitive prompt switched cleanly to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (recording `cacheRead: 0, cacheWrite: 1596`).

## 6. Harbor Integration & Live Container Verification

- `adapters/routed_pi.py` (`RoutedPi`) subclasses `harbor.agents.installed.pi:Pi` (`harbor==0.28.0`), uploads `src/` + `policy/`, links global `node_modules`, passes `--extension /opt/routed-harness/src/index.ts --provider router --model auto`, and directs `decisions.jsonl` + `receipt.txt` (written on `agent_settled` so headless `--print` runs keep receipts) into Harbor's agent logs.
- **Verified Harbor smoke trace (`smoke-artifacts/harbor-smoke-decisions.jsonl`, `smoke-artifacts/runs-smoke/2026-12-11__19-07-33/smoke-check__E9i3vDG/result.json`):** Completed with `reward: 1.0`, `agent_info.name: "routed-pi"`, `version: "1.8.0"`, joined real Gemini usage (`$0.00155775`), and exercised `no-switch-retry` after a live `503 UNAVAILABLE` error.
- **Estimate vs. reported usage (quoted from `smoke-artifacts/harbor-smoke-decisions.jsonl`):**
  - Call 1 (`user`, `google/gemini-3.1-flash-lite`): `switchEstimate` predicted `inputTokens: 292, outputTokens: 900, totalCostUsd: $0.001423`; provider reported `actualUsage` `input: 1563, output: 117, cacheRead: 0, cost: $0.000566` (turn-1 `chars/4` underestimated Pi's ~1,500-token system+tool prefix, while actual output was 117 vs. the 900-token default).
  - Call 2 (`continuation`, 8,494ms later): `stayEstimate` used measured `lastPromptTokens: 1563` and predicted `cacheReadTokens: 1563, inputTokens: 256, totalCostUsd: $0.001453`; provider reported `input: 1700, cacheRead: 0, output: 43, cost: $0.000490` (Google implicit caching did not trigger at ~1.6k tokens).
  - Call 3 (`continuation`) failed (`503 UNAVAILABLE`, `cost: $0`); Call 4 (`retry`) held via `no-switch-retry` and succeeded (`input: 1762, output: 41, cost: $0.000502`).

