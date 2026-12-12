# Memo: Model Routing Evaluation for Copperline Engineering

**To:** VP of Engineering, Copperline  
**From:** Internal Tooling Team  
**Date:** 12 December 2026  

---

## Recommendation

**Do not enable unattended mid-session model switching in production until Copperline provisions a paid, non-rate-limited escalation target (outside OpenRouter `:free`) and completes a larger paid-tier evaluation (`n >= 20`).** Our `v0.4.0` post-evaluation release fixes both critical safety bugs discovered during our initial `HELDOUT.md` run—eliminating the Gemini 3 `thought_signature` crash (`0` HTTP 400 errors across `75` live calls) and closing the sensitive-path fallback bypass (`0` floor violations across `480` test combinations and replay)—so `v0.4.0` is ready for **opt-in shadow mode or single-task `subtask` delegation**, but remains blocked from full production savings proof until unthrottled escalation quotas replace free tiers.

---

## What Routing Saved and Cost

### 1. Frozen Held-Out Comparison (`v0.3.0`, `HELDOUT.md`, `n = 5`)
- **Pass rate:** `Best` (`rules`, `v0.3.0`) passed **`1/5` (`20.0%`)**, matching pinned `B` (`google/gemini-3.1-flash-lite`, `1/5`) and outperforming pinned `A` (`google/gemini-3.5-flash`, `0/5` under `20 RPD / 5 RPM / 503` limits).
- **Cost:** `Best` spent **`$0.0730` total (`$0.0730` per passed task)** vs **`$0.1432` for `B` (`49.0%` savings)** and **`$0.2485` for `A` (`70.6%` savings)** at **`87.3%` cache hit rate**.
- **Where `Best` (`v0.3.0`) did worse:** It crashed on turn 5 of `copier-2646` (Gemini HTTP 400 `missing thought_signature`) and ran **`2.39×` slower per call than `B`** (`5192 ms` vs `2171 ms`) due to free-tier OpenRouter latency before OpenRouter hit its `50 req/day` cap on `hermes-webui`.

### 2. Post-Evaluation Engineering Regression & Unseen Verification (`v0.4.0`, `evaluations/v0.4.0/`)
- **Held-out regression (`5` tasks, `v0.4.0`):** Passed **`1/5`** (`olofk__fusesoc-776_interface` at **`$0.0246`**) for **`$0.1009` total** (`2361 ms` median call latency, **`0` Gemini HTTP 400 crashes**, **`16` compatibility-guard protections**). On the remaining 4 tasks, when stagnation/failure triggered escalation to tier-2 OpenRouter, all `20` escalated/retry calls failed on OpenRouter's `50 req/day` free limit (`429`), not inside the router.
- **Unseen isolated `subtask` task (`subtask-dev-check`, `n = 1`):** Passed **`1/1`** in `85.0s` at **`$0.0109`** vs **`$0.0655`** estimated Config A cost (`83.3%` estimated savings), proving live Level-2 child spec isolation (`5` parent + `1` child trace).

---

## Concrete Walkthroughs: Stay, Failed Escalation & Cross-Provider Switch

Three trace-backed cases from our actual receipts and `decisions.jsonl` show every path an engineer sees:

1. **Successful warm stay (`olofk__fusesoc-776_interface`, `v0.3.0` `208f822f`, plus `v0.4.0` pass `LA5PaxZ`):**
   - `rules` evaluates clean tool progress -> selects `google/gemini-3.1-flash-lite` (`low`, tier 1); `enforceFloors`, `applyCeilingAndLatency`, and `applyNoSwitchRules` allow keeping the warm prefix; `stayEstimate = $0.001994` vs actual reported **`$0.002019`** (`2,105` uncached input, `16,435` cached, `721` output; `$0.000025` delta). In `v0.4.0` regression (`LA5PaxZ`), `fusesoc` passed again (`1.0`) at **`$0.0246`** vs **`$0.1473 [ESTIMATE]`** on Config A.
2. **Failed escalation fixed by `v0.4.0` (`copier-org__copier-2646`: `v0.3.0` `588e550e` -> `v0.4.0` `69df7183`):**
   - After 3 stalled turns (`turnsWithoutProgress >= 3`), mandatory `failedStepUpMinimumTier = 2` triggers and `rules` suggests `google/gemini-3.5-flash` (`high`, tier 3).
   - **In frozen `v0.3.0` (`588e550e`):** Switching `4,049` warm prefix tokens jumped cost `~9.61×` (`$0.001515` stay -> `$0.014557` switch) and **crashed Gemini with HTTP 400 (`missing thought_signature`)** because Pi `1.8.0` strips `thoughtSignature` across distinct Google model IDs.
   - **In `v0.4.0` (`69df7183`):** `compatibilityGuard` inspects `toolCallHistoryModels`, **blocks `gemini-3.5-flash` (`applied: true`)**, and selects floor-compliant cross-provider `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` (`engine-suggestion-allowed+compatibility-guard+step-up-despite-switch-cost`). Zero Gemini HTTP 400 errors occurred (`copier` stopped only when OpenRouter hit its `50 req/day` free-tier `429` limit). Resulting receipt:
   ```text
   Routed receipt: decisions=9 (session=9, subtask=0), switches=4
   model mix: google/gemini-3.1-flash-lite: 5 call(s) ($0.0050); openrouter/nvidia/nemotron-3-ultra-550b-a55b:free: 4 call(s) ($0.0000)
   actual cost=$0.0050 (estimated selected=$0.0076)
   tokens: input=16117, cacheRead=8078, cacheWrite=0, output=495, cacheHitRate=33.4%
   estimated pinned Config A (google/gemini-3.5-flash) cost=$0.0298 [ESTIMATE] (estimated delta=$0.0249)
   ```
3. **Cross-provider switch & cache reset (`nesquena__hermes-webui-330_interface`, `v0.3.0` `8ccb41f1`):**
   - Touching an `auth/` path triggered `sensitiveMinimumTier = 2`. Moving from `google/gemini-3.1-flash-lite` (`$0.002491` warm stay) to `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` invalidated Google's warm cache cleanly in telemetry (`cacheRead: 0`, **`40,445` uncached input tokens** on the switch call) before warming OpenRouter's cache across subsequent turns (`1,086,450` cached tokens total).

---

## How an Engineer Sees Decisions & Turns Routing Off

- **Inspect live decisions:** Run **`/route`** inside Pi to print the latest model, policy rule, warm/cold cache state, stay vs. switch cost estimates, and active signals in plain words.
- **Inspect task cost & savings:** Run **`/receipt`** (also written automatically to `receipt.txt` alongside `decisions.jsonl`).
- **One-command kill switch:** Run **`/routeoff`** inside any Pi session to immediately disable routing and pin Pi back to `policy.routingOffPinnedModel` (`google/gemini-3.5-flash` at `medium` effort). Re-enable with **`/routeon`**.

---

## Deployment Readiness, Monitoring & Rollback Conditions

- **Readiness gates before wider rollout:** (1) Replace OpenRouter `:free` with a billed, non-Google tier-2/3 endpoint (`>= 50 RPM`, zero daily ceiling block); (2) run `n >= 20` tasks on held-out repositories matching Copperline's monorepo paths (`payments/`, `auth/`); (3) verify `python3 scripts/validate_traces.py` passes with `errors=0`.
- **Production monitoring signals:** `policy-no-eligible-model` trace rate (`>0` indicates missing compatible tier-2 provider capacity), `compatibilityGuard.applied` count, `429`/`error` stop-reason rate per provider, actual-vs-estimated cost ratio, and p50/p90 call latency vs `latencyTargetMsPerCall` (`90,000 ms`).
- **Immediate rollback triggers:** Any `PolicyViolationError`, any HTTP 400 schema rejection after a switch, `>10%` task drop on `payments/`/`auth/` canary runs, or sustained `p50` latency regression `>2×` pinned baseline -> instruct engineers to run **`/routeoff`** or unset `--extension src/index.ts`.
