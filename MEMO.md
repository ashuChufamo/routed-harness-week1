# Memo: Model Routing Evaluation for Copperline Engineering

**To:** VP of Engineering, Copperline  
**From:** Internal Tooling Team  
**Date:** 12 December 2026  

## Recommendation

**Do not enable unattended mid-session model switching across the Gemini 3 family in production yet.** Deploy the plugin first in **read-only/cost-aware shadow mode** or restrict routing to **compatible cross-provider fallbacks / same-model effort adjustments** until two verified bugs from our held-out evaluation are patched: (1) cross-model Gemini 3 `thought_signature` serialization failure (`copier-org__copier-2646`), and (2) an allowlist-fallback floor bypass in `enforceFloors` (`src/router.ts:75-86`).

## What Routing Saved and Cost on Held-Out Tasks

Across the 5 shared held-out SWE-rebench tasks in Harbor (`HELDOUT.md`, Pi `1.8.0`):

- **Pass rate:** `Best` (`rules` policy router) passed **`1/5` (`20.0%`)**, matching pinned `B` (`google/gemini-3.1-flash-lite`, `1/5`, `20.0%`) and outperforming pinned `A` (`google/gemini-3.5-flash`, `0/5`, which exhausted free-tier `20 RPD / 5 RPM` limits and hit `503` spikes).
- **Cost:** `Best` spent **`$0.0730` total (`$0.0730` per passed task)** vs **`$0.1432` for `B` (`49.0%` savings)** and **`$0.2485` for `A` (`70.6%` savings)**, achieving an **`87.3%` cache hit rate** (`3.10M` cached tokens out of `3.56M` prompt tokens). On the shared passing task (`olofk__fusesoc-776_interface`), `Best` solved it in 9 calls for **`$0.0216`** vs `$0.0392` on `B`.
- **What it cost us (where `Best` did worse):**
  1. **Real mid-session failure:** On `copier-org__copier-2646`, stepping up from `gemini-3.1-flash-lite` to `gemini-3.5-flash` at call 5 crashed immediately with **Gemini HTTP 400 (`Function call is missing a thought_signature in functionCall parts`)**, losing turns that both `A` (`15` calls) and `B` (`14` calls) executed.
  2. **2.39× slower call latency than `B`:** Median LLM call latency rose from `2171 ms` (`B`) to `5192 ms` (`Best`) because cross-provider switches to `openrouter/nvidia/nemotron-3-ultra-550b-a5b:free` (`56/87` calls) ran slower and hit OpenRouter's `50 req/day` free limit on `hermes-webui`.
  3. **Sample-size limit:** `n=5` under free-tier quotas cannot detect small pass-rate drops in paid production use.

## What Copperline Engineers Will See & How to Turn It Off

- **Transparent controls:** Policy rules live in one JSON file (`policy/router-policy.json`, documented in `POLICY.md`), separate from swappable decision engines (`rules`, `cost-aware-rules`, `hosted-classifier`).
- **Live explanation & audit trail:** Engineers run `/route` inside Pi to inspect the last decision in plain text (selected model, triggered rule, stay vs. switch cost estimates, and active signals). Every session writes a machine-readable JSONL log (`decisions.jsonl`, `87` records validated with `0` errors) and an end-of-task `receipt.txt` showing the model mix, cache hit rate, actual cost, and estimated pinned-`A` counterfactual labelled `[ESTIMATE]`.
- **One-command kill switch:** Running **`/routeoff`** inside any Pi session immediately disables routing and pins Pi back to a single model (`policy.routingOffPinnedModel`, `google/gemini-3.5-flash` at `medium` effort).
