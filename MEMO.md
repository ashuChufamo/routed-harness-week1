# Memo: Model Routing Evaluation for Copperline Engineering

**To:** VP of Engineering, Copperline  
**From:** Internal Tooling Team  
**Date:** 12 December 2026  

---

## Recommendation

**Do not enable unattended mid-session model switching in production until Copperline provisions a paid, non-rate-limited escalation target (outside OpenRouter `:free`) and completes a larger paid-tier evaluation (`n >= 20`).** Our remediated release (`v0.4.1` on `v0.4.1-remediation`) eliminates the historical Gemini 3 `thought_signature` crash, enforces mandatory policy floors on all fallback paths with fail-closed blocked tracing, and distinguishes warm vs. cold cache switching economics—making it ready for **opt-in shadow evaluation or Level-2 `subtask` delegation**, while held back from broad rollout until paid escalation capacity is tested.

---

## What Routing Saved and Cost

### 1. Frozen Held-Out Comparison (`v0.3.0`, `HELDOUT.md`, `n = 5`)
- **Pass rate:** `Best` (`rules`, `v0.3.0`) passed **`1/5` (`20.0%`)**, matching pinned `B` (`google/gemini-3.1-flash-lite`, `1/5`) and outperforming pinned `A` (`google/gemini-3.5-flash`, `0/5` under `20 RPD / 5 RPM / 503` limits).
- **Cost:** `Best` spent **`$0.0730` total (`$0.0730` per passed task)** vs **`$0.1432` for `B` (`49.0%` savings)** and **`$0.2485` for `A` (`70.6%` savings)** at **`87.3%` cache hit rate**.
- **Where `Best` (`v0.3.0`) did worse:** Crashed on turn 5 of `copier-2646` (`thought_signature` HTTP 400) and ran **`2.39×` slower per call than `B`** (`5192 ms` vs `2171 ms`) due to free-tier OpenRouter latency before OpenRouter hit `50 req/day`.

### 2. Post-Evaluation Engineering Regression & Unseen Task (`v0.4.0`)
- **Held-out regression (`5` tasks):** Passed **`1/5`** (`olofk__fusesoc-776_interface` at **`$0.0246`**) for **`$0.1009` total** (`2361 ms` median call latency, **`0` Gemini HTTP 400 crashes**, **`16` compatibility-guard protections**). On the 4 failing tasks, all `20` escalated OpenRouter calls returned `429: free-models-per-day` (pre-run usage `51/50`).
- **Unseen isolated `subtask` task (`subtask-dev-check`, `n = 1`):** Passed **`1/1`** in `85.0s` at **`$0.0109`** vs **`$0.0655 [ESTIMATE]`** on Config A.

---

## Concrete Trace-Backed Walkthroughs

### Example A — Warm-Cache Stay (`208f822f`, `olofk__fusesoc-776_interface`)
- **Why stay was economical:** `previous` was `google/gemini-3.1-flash-lite` (`low`, tier 1), `cacheState` was `warm: true` (`2,725 ms < 300s` TTL, no compaction), and `rules` saw steady progress (`engine-suggestion-allowed`). Keeping the `18,402`-token prefix warm priced `stayEstimate` at **`$0.00199405`** (`$0.00046005` cache read + `$0.000184` new input + `$0.001350` output), avoiding a cold cache rewrite.
- **Estimated vs. actual usage:** Actual provider usage reported `16,435` `cacheRead`, `2,105` uncached `input`, `721` `output`, **`$0.002018625`** (`$0.002019`) billed—within `$0.000025` of estimate—and the call finished cleanly (`taskOutcome: "stop"`, verifier `PASS`).

### Example B — Expensive Capability Escalation & Failure (`588e550e`, `copier-org__copier-2646`)
- **Why capability escalation overrode cost:** After 3 stalled turns without test/edit progress (`turnsWithoutProgress >= 3`), mandatory `failedStepUpMinimumTier = 2` required escalation to `google/gemini-3.5-flash` (`high`, tier 3). Staying on warm `gemini-3.1-flash-lite` (`4,049` prefix tokens, `8,042 ms`) was estimated at **`$0.001515225`**, while switching uncached to `gemini-3.5-flash` was estimated at **`$0.0145575`** (`9.61×` cost jump). Policy accepted the escalation under `+step-up-despite-switch-cost`.
- **What subsequently failed (`v0.3.0`) vs. remediation:** In `v0.3.0`, Pi `1.8.0` stripped `thoughtSignature` across the Google model change (`transform-messages.js:116-118`), causing Gemini HTTP 400 (`actualUsage.cost = $0`, `taskOutcome = "error"`). In `v0.4.0`/`v0.4.1`, `compatibilityGuard` blocks intra-Google switches after signed tool calls and selects OpenRouter (`69df7183`, `0` HTTP 400 errors across `75` live calls).

### Example C — Cross-Provider Cache Reset (`8ccb41f1`, `nesquena__hermes-webui-330_interface`)
- **Sensitive-path transition & cache reset:** Touching an `auth/` path triggered `sensitiveMinimumTier = 2`, transitioning from `google/gemini-3.1-flash-lite` (`tier 1`, `32,604` warm prefix at `2,689 ms`, `stayEstimate = $0.0024911` [ESTIMATE]) to `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` (`tier 2`, `switchEstimate = $0` on `:free`).
- **Reported usage:** The provider switch completely reset cache hits as predicted: OpenRouter reported **`cacheRead = 0`**, **`input = 40,445`** uncached tokens, `output = 76`, `cost = $0`, `durationMs = 3938` (`toolUse`), before subsequent OpenRouter turns warmed up to `1,086,450` cached tokens.

*(All pinned Config A baseline figures in receipts are countersigned `[ESTIMATE]`.)*

---

## Human Visibility, Controls & Operational Gates

- **Live explanation & receipts:** `/route [n]` explains recent decisions, cache state, stay vs. switch estimates, and active constraints; `/receipt` and `receipt.txt` report model mix, cost, cache hit rate, and counterfactual Config A cost (`[ESTIMATE]`).
- **One-command kill switch:** Running **`/routeoff`** immediately pins Pi to `google/gemini-3.5-flash` (`medium`); **`/routeon`** restores `router/auto`.
- **Readiness, monitoring & rollback gates:** Do not promote beyond canary until OpenRouter `:free` is replaced by a paid non-Google escalation model, monitored on `n >= 20` tasks (`policy-no-eligible-model`, `compatibilityGuard.applied`, `429` error rates, latency vs `90,000 ms`), with immediate rollback via `/routeoff` on any `PolicyViolationError`, HTTP 400 after switch, or `>10%` pass-rate drop.
