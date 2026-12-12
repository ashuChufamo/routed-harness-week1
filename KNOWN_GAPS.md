# Known Gaps

Items `#1`, `#2`, and `#5` below were open defects/coverage gaps in frozen `v0.3.0-frozen` (`main` `b38d2b0`) and have been **fixed/verified in `v0.4.0-post-eval`**, while preserving full disclosure of both historical behavior and remaining production limitations.

1. **Mid-session Gemini 3 `thought_signature` crash (`copier-org__copier-2646`) — FIXED IN `v0.4.0`:**
   - *Historical `v0.3.0`:* Switching mid-session from `google/gemini-3.1-flash-lite` to `google/gemini-3.5-flash` after `toolUse` turns triggered Gemini HTTP 400 (`Function call is missing a thought_signature in functionCall parts`, `traces/decisions.jsonl` `588e550e`) because `@earendil-works/pi-ai@1.8.0` (`transform-messages.js:116-118`) strips `thoughtSignature` across distinct model IDs.
   - *`v0.4.0` status:* Fixed via `hasIncompatibleGoogleToolHistory` + `compatibilityGuard` (`src/router.ts`), verified in `tests/gemini-compat.test.mjs`, `REPLAY.md` (`588e550e`), and `v0.4.0` regression (`16` activations, `0` HTTP 400 errors across `75` calls).
   - *Remaining limitation:* Without a third non-Google paid provider (or compaction/handoff with explicit user-visible summary), sessions that used Google `flash-lite` for tool calls and cannot reach OpenRouter cannot safely step up to `gemini-3.5-flash`.
2. **Allowlist-fallback floor bypass (`src/router.ts:75-86` in `v0.3.0-frozen`) — FIXED IN `v0.4.0`:**
   - *Historical `v0.3.0`:* `enforceFloors` returned `minimumTierModel(policy, defaultMinimumTier)` when an engine suggested a non-allowlisted model, bypassing `sensitiveFloor` and `failureFloor` (`56/87` diffs in `REPLAY.md` Candidate 1).
   - *`v0.4.0` status:* Fixed via `computeMandatoryFloors` + fallback floor check + final `assertPolicyInvariants()` throwing `PolicyViolationError` if no eligible model satisfies all invariants (`tests/policy-invariants.test.mjs`, `REPLAY.md` `0` floor violations).
3. **Free-tier provider quotas & baseline `A` throttling (`n=5` underpowered) — OPEN:**
   - Google AI Studio Free Tier caps `gemini-3.5-flash` at `20 RPD / 5 RPM` (exhausted across `Config A` and pre-run `v0.4.0` probes), `gemini-3.1-flash-lite` at `250k TPM` (`Config B` `429` on 3 tasks), and `openrouter` `:free` at `50 req/day` (`Config Best` exhausted OpenRouter at `hermes-webui` calls 25–28; `v0.4.0` regression hit OpenRouter `429` on `20/20` escalated calls across all 5 tasks).
   - `olofk__fusesoc-776_interface` in `Config A` had two failed/zero-quota setup attempts before retrying cleanly on `.env` Key 1 (`PinnedPi`) after `08:00 UTC`.
   - With `n=5` (`95%` Wilson CI `3.6%–62.4%`) and zero paid escalation headroom, pass-rate equivalence on paid tiers remains unverified (`C11`).
4. **Container DNS/network & bundle workarounds — OPERATIONAL ENV LIMITATION:**
   - Active host network (`10.130.196.28`) blocked external UDP DNS and dropped `git clone nvm` streams. `scripts/docker-compose.dns.yaml` sets `dns` + `ipv4first`, and `adapters/routed_pi.py` unpacks `/tmp/pi-nvm-bundle.tar.gz` when present; both are outside `src/`/`policy/` and cleanly inspectable.
5. **Sub-task (`Level 2`) live execution coverage — VERIFIED ON UNSEEN TASK (`n=1`); `0` ON `HELDOUT.md`:**
   - All `5` SWE-rebench tasks in `HELDOUT.md` (`87` calls in `v0.3.0`, `69` in `v0.4.0`) remained single-session (`subtask=0`).
   - Live Level-2 execution was verified in `evaluations/v0.4.0/runs/independent/` (`subtask-dev-check`, `reward: 1.0`, `1` live child `subtask` call on `google/gemini-3.1-flash-lite` costing `$0.005019`) and via executable sentinel test (`tests/subtask-isolation.test.mjs`).
6. **Non-`rules` engine coverage on Harbor containers — OPEN:**
   - `cost-aware-rules` and `hosted-classifier` are unit-, fault-, and smoke-tested (`tests/router.test.mjs`, `tests/policy-invariants.test.mjs`, `scripts/smoke-router.cjs`), but only `engine=rules` ran end to end inside Harbor SWE-rebench containers due to free-tier RPD limits.
7. **Turn-1 prefix, multi-turn `subtask`, and zero `cacheWrite` live coverage — OPEN:**
   - Turn-1 `chars/4` underestimates Pi's actual prompt (`188` est vs `1,793` actual on `8038d770`) because Pi's system prompt and tool schemas lie outside `request.messages`.
   - Parent `switchEstimate` for `level="subtask"` prices a single fresh call (`$0.001462`), whereas the spawned child executed multiple turns (`$0.005019` actual on `subtask-dev-check`).
   - While `estimateCallCost` supports non-zero `cacheWriteUsdPerMillion` (tested synthetically at `$1.25/M`), live Google/OpenRouter policy models report `cacheWriteUsdPerMillion = 0` (`cacheWriteCostUsd = $0` on live runs).
8. **Sim Hours artifact note:** `interim/PLAYS.md` does not mirror the manual Sim Hours debrief transcript locally (`interim/ADMISSION.md` records the 3 admitted scenarios and `88/100` grade).
