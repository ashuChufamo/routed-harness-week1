# Routed Harness Design (`v0.4.1-remediation`)

Pinned platform: `@earendil-works/pi-coding-agent@1.8.0` (`@earendil-works/pi-ai@1.8.0`), `harbor==0.28.0` (`adapters.routed_pi:RoutedPi` extending `harbor.agents.installed.pi:Pi`), Node `v24.22.0`, Docker `29.10.1`. `ROUTER_VERSION = "0.4.1"`.  
*(Note: Original held-out submission ran frozen `v0.3.0-frozen`; `v0.4.0`/`v0.4.1` improvements preserve historical `runs/` and `traces/decisions.jsonl` untouched.)*

## 1. Engines and Shared Interface

All decision engines implement `DecisionEngine` (`src/types.ts`): `suggest(input: EngineInput) -> { provider, modelId, thinkingLevel, confidence, rationale, signals }`. Three swappable engines sit behind `ROUTED_HARNESS_ENGINE` with zero policy edits:
1. `rules` (`src/engines/rules.ts`, no LLM): deterministic session-feature routing.
2. `cost-aware-rules` (`src/engines/costAware.ts`, no LLM): higher failure thresholds before tier escalation.
3. `hosted-classifier` (`src/engines/classifier.ts`): calls OpenAI-compatible classifier when configured, falling back cleanly to `rules` on missing config, non-200, malformed JSON, or 8s timeout.

## 2. Policy Enforcement & Invariant Pipeline (`src/router.ts`)

`policy/router-policy.json` (`v0.4.0`) is pure data mirrored 1:1 in `POLICY.md`. Enforcement runs strictly **after** `engine.suggest()` in fixed precedence:
1. `computeMandatoryFloors`: computes `hardBaseFloor = max(defaultMinimumTier, neverBelowTier, sensitiveFloor)` and `mandatoryMinTier = max(hardBaseFloor, failureFloor)`, plus `costCeilingTriggered` (`cumulativeCostUsd >= 2.50 && !sensitive`).
2. `enforceFloors`: resolves unknown/removed models using `mandatoryMinTier` (fixing the `v0.3.0` fallback bypass) and clamps any below-floor suggestion.
3. `applyCeilingAndLatency`: enforces `$2.50` non-sensitive cap and `90s` latency thinking clamp.
4. `applyNoSwitchRules`: applies `no-switch-retry` and `step-down-progress-gate` (`2` clean turns) **only** when `previous` is allowlisted and satisfies `effectiveMinTier`.
5. `compatibilityGuard`: checks Google Gemini 3+ candidates against `toolCallHistoryModels`.
6. `switchIsWorthIt` (`warm` vs `cold`): applies warm (`$0.01 / 8%`) or cold (`$0.00 / 2%`) thresholds including `switchingOverheadUsd`.
7. `assertPolicyInvariants`: final non-bypassable check before trace emission; throws `PolicyViolationError` (logging a `"blocked"` trace) if no eligible compatible model exists.

## 3. Two Levels of Routing and Context Isolation

1. **Level 1 — Session routing (`router/auto`, `src/index.ts`, `src/router.ts`):** Leaves Pi's system prompt, tool list, and message history completely untouched to preserve prompt caches.
2. **Level 2 — Sub-task routing (`subtask` tool, `src/subtask.ts`):** Builds a self-contained prompt containing **only** `title`, `mode`, `targetPaths`, `spec`, and `constraints`—zero parent messages, thinking blocks, or tool outputs. Executes `pi --mode json -p --no-session --no-extensions --tools <modeTools> <specPrompt>`, cold-cache costed (`cacheState.state = "initial"`), and reports child totals once via `pi.appendUsage({ kind: "subagent", ... })`.

## 4. Switch-Cost Mathematics & Worked `588e550e` Example (`src/cost.ts`)

For prefix size $P$ (measured `lastPromptTokens` or fallback `chars / 4`), estimated new input $N = \max(256, \lfloor 0.04 P \rfloor)$, and default output $O = 900$:
- **Warm Stay:** $\text{Cost}_{\text{warm}} = 10^{-6}\big(P \cdot r_{\text{cacheRead}} + N \cdot r_{\text{in}} + N \cdot r_{\text{cacheWrite}} + O \cdot r_{\text{out}}\big)$
- **Cold Stay or Switch:** $\text{Cost}_{\text{cold}} = 10^{-6}\big((P+N)\cdot r_{\text{in}} + (P+N)\cdot r_{\text{cacheWrite}} + O \cdot r_{\text{out}}\big) + \text{overhead}$
- **Cache loss vs. cache-write premium vs. uncached input:** Cache loss is $\max(0, \text{Stay}_{\text{cold}} - \text{Stay}_{\text{warm}})$ from losing $P$'s discounted `cacheRead` rate. Ordinary uncached input bills $(P+N)\cdot r_{\text{in}}$; cache-write premiums bill an extra $(P+N)\cdot r_{\text{cacheWrite}}$ alongside uncached input (`cacheWriteTokens = uncachedInputTokens` when `writeCache=true`).

**Independently verified worked example — historical decision `588e550e` (`copier-org__copier-2646`, turn 4):**
- Inputs: $P = 4{,}049$ warm tokens (`lastPromptTokens`, `8,042 ms < 300s`, no compaction), $N = \max(256, \lfloor 0.04 \times 4049 \rfloor) = 256$, $O = 900$.
- **Stay (`google/gemini-3.1-flash-lite`, warm):** $4049 \times \$0.025/\text{M} = \$0.000101225$ (cache read) $+ 256 \times \$0.25/\text{M} = \$0.000064$ (uncached input) $+ 256 \times \$0 = \$0$ (cache write) $+ 900 \times \$1.50/\text{M} = \$0.001350$ (output) $= \mathbf{\$0.001515225}$ (`$0.001515`).
- **Switch (`google/gemini-3.5-flash`, cold):** $4305 \times \$1.50/\text{M} = \$0.0064575$ (uncached input) $+ 4305 \times \$0 = \$0$ (cache write) $+ 900 \times \$9.00/\text{M} = \$0.008100$ (output) $= \mathbf{\$0.0145575}$ (`$0.014557`), a **`9.61×`** cost jump (`$0.0145575 / $0.001515225`).
- Note: `estimateCallCost()` explicitly computes `cacheWriteTokens * cacheWriteUsdPerMillion`; Google's configured write rate in `router-policy.json` is `$0.00/M` (synthetic non-zero write premiums are verified in `tests/switch-economics.test.mjs`).

**Compaction & Switch Losses (`cacheStateFor` Transition Lifecycle):** Both `session_compact` (`compactionResetPending = true`) and branch `compaction` entries force `compactionSinceLastCall = true` (`stayState = "compacted"`, `warm = false`), even within the `300s` TTL.

| Event | Expected `cacheState.state` | Expected `cacheState.warm` | Cost Effect |
|---|---|---|---|
| Initial request (`reason="user"` or `subtask`) | `initial` | `false` | Full uncached input + cache write baseline |
| Normal continuation within TTL (`< 300s`) | `warm` | `true` | Prefix billed at discounted `cacheReadUsdPerMillion` |
| Session compaction (`session_compact` / entry) | Invalidates cache (`compactionSinceLastCall: true`) | Reset for next decision | Triggers post-compaction cold state |
| First post-compaction request (even `< 300s`) | `compacted` | `false` | Treated as cold; `coldMinimumSavingsRatio` (`2%`) applies |
| Subsequent eligible continuation (`< 300s`) | `warm` | `true` | Restores warm cache-read pricing on same model |

Switching models loses: (a) prompt-cache prefix continuity (`"cross-provider"` when changing providers), (b) other-model thinking blocks, and (c) Gemini `thoughtSignature` across distinct model IDs. Effort-only changes on the same model preserve cache and signatures. Every trace records `routerVersion`, `mandatoryMinimumTier`, `blockedReason`, `violatedConstraints`, and `rejectedCandidates` when blocked (`policy-no-eligible-model`).

## 5. Gemini `thought_signature` Root Cause (`@earendil-works/pi-ai@1.8.0`)

Inspecting `node_modules/@earendil-works/pi-ai/dist/api/` proved why `588e550e` failed with Gemini HTTP 400 (`Function call is missing a thought_signature in functionCall parts`):
- `google-generative-ai.js:146-151` stores `part.thoughtSignature` on `gemini-3.1-flash-lite` tool calls (`copier` `pi.txt` lines 10, 19, 28, 37 all carry `thoughtSignature: true`).
- However, `transform-messages.js:116-118` unconditionally executes `if (!isSameModel && toolCall.thoughtSignature) delete normalizedToolCall.thoughtSignature`, and `google-shared.js:232,272` gates replay on `isSameProviderAndModel = (msg.provider === model.provider && msg.model === model.id)`.
- Therefore switching from `google/gemini-3.1-flash-lite` to `google/gemini-3.5-flash` after `toolCall` turns strips valid signatures inside Pi before Google receives the payload. `v0.4.0`'s `compatibilityGuard` detects this and blocks incompatible Google switches without fabricating signatures or dropping history.

## 6. Mid-Run & Harbor Verification

- **Controlled mid-run check (`scripts/test-midrun-model-change.mjs`):** Verified `pi.setModel()` in `tool_execution_end` switches the very next LLM call in the same turn (`switchedImmediatelyOnNextCall: true`).
- **Historical Harbor `v0.3.0` (`runs/Best`):** `87` decisions validated (`errors=0`), `1/5` passed (`$0.0730`), `29` non-error Google calls summed `$0.078994` estimated vs `$0.073025` actual (`+8.2%`, MAE `$0.002427/call`).
- **Live `v0.4.0` unseen `subtask` verification (`evaluations/v0.4.0/runs/independent`):** `subtask-dev-check` passed (`reward: 1.0`) with `6` `v0.4.0` decisions (`session=5, subtask=1`), `subtask` child actual cost `$0.00502` on `google/gemini-3.1-flash-lite`.

## 7. Rejected Design Alternatives & Trade-offs

- **Rejected: Rewriting `before_provider_request` to drop/compact history automatically on cross-model Gemini switches.** Dropping or summarizing history inside `before_provider_request` breaks prefix caching and violates Pi context integrity (costly and opaque); blocking incompatible upgrades cleanly in `compatibilityGuard` preserves history verbatim.
- **Rejected: Fabricating dummy `thoughtSignature` placeholders.** Synthesizing signatures to force Gemini acceptance violates provider protocol contracts and assignment integrity rules (`Never fabricate signatures`).
- **Rejected: Automatically switching models solely because `stayState` is cold.** Even on a cold cache, unforced switches incur output/latency differences and cross-provider overhead; `v0.4.0` requires non-zero relative savings (`coldMinimumSavingsRatio: 0.02`).
