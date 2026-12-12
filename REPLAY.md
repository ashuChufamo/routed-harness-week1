# Policy Replay

Offline policy replay using `scripts/replay_policy.py` against all **`87`** historical held-out decision records in `traces/decisions.jsonl`. Replay verifies policy determinism and constraint enforcement; **counterfactual replay does not establish realized task pass rates, wall-clock latency, or live API billing outcomes**, because downstream turns depend interactively on tool execution and model responses.

---

## 1. Frozen Historical Baseline (`policy/router-policy.json` from `v0.3.0-frozen`, `--mode v03`)

Preserves the exact zero-difference historical baseline before `v0.4.0` modifications:

```bash
git show v0.3.0-frozen:policy/router-policy.json > /tmp/v03-policy.json
python3 scripts/replay_policy.py --traces traces/decisions.jsonl --policy /tmp/v03-policy.json --mode v03
```

Observed output:
- `total`: `87`
- `changed`: `0`
- `diffs`: `[]`

Confirms 100% parity between containerized Harbor `v0.3.0-frozen` execution and offline `--mode v03` replay.

---

## 2. Revised `v0.4.0` Policy & Router Replay (`policy/router-policy.json` `0.4.0`, `--mode v04`)

Command:
```bash
python3 scripts/replay_policy.py --traces traces/decisions.jsonl --policy policy/router-policy.json --mode v04
```

Observed output:
- `mode`: `"v04"`
- `total`: `87`
- `changed`: `1`
- `floorViolations`: `0`
- `compatibilityActivations`: `1`
- `coldCacheChanges`: `0`
- `estimatedCostDeltaUsd`: `-0.014557`

Material diff:
- **`588e550e-5288-402d-877e-7bd0c9c7c237`** (`copier-org__copier-2646`, call 5):
  - **Original (`v0.3.0`):** `google/gemini-3.5-flash` (`high`), `engine-suggestion-allowed+step-up-despite-switch-cost`, estimated switch cost `$0.0145575` (crashed live with Gemini HTTP 400 missing `thought_signature`).
  - **Replayed (`v0.4.0`):** `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free`, `engine-suggestion-allowed+compatibility-guard+step-up-despite-switch-cost`.
  - **Why it changed:** `toolCallHistoryModels` contained prior `google/gemini-3.1-flash-lite` `toolCall` turns with `thoughtSignature`. `v0.4.0`'s Gemini compatibility guard rejected cross-model escalation inside Google Gemini 3 (`gemini-3.5-flash`), satisfied `failedStepUpMinimumTier = 2` via the compatible cross-provider tier-2 model (`nemotron-3-ultra:free`), and saved `$0.014557` in estimated next-call cost on that turn (subject to OpenRouter `50 req/day` availability in live execution).

Why `coldCacheChanges = 0` on these 87 records:
- Turn-1 calls already started on compatible tier-1/tier-2 models where `v0.4.0` (`coldMinimumSavingsRatio: 0.02`) agrees with `rules`, and no mid-session call experienced an expired TTL (`>300s`) or compaction reset (`compactionCount > 0`) where `v0.3.0` and `v0.4.0` diverged.

---

## 3. Candidate Policy 1 — Remove OpenRouter Free Tier & Raise Failure Floor (`v03` vs. `v04`)

**Policy change:** Remove `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` from `models` and set `floors.failedStepUpMinimumTier = 3`.

| Replay Mode | `total` | `changed` | `floorViolations` | `compatibilityActivations` | What Happened |
|---|---:|---:|---:|---:|---|
| `--mode v03` (legacy bug) | `87` | `56` | **`56`** | `0` | All `56` sensitive turns (`hermes-webui` `21` + `ytmusicapi` `35`) fell back to **`google/gemini-3.1-flash-lite` (`tier 1`)** via `allowed-model-fallback`, silently violating `sensitiveMinimumTier = 2`. |
| `--mode v04` (fixed) | `87` | `57` | **`0`** | `57` | Both `56` sensitive turns and `copier` `588e550e` previously used `google/gemini-3.1-flash-lite` for `toolCall` turns, so intra-Google upgrades (`gemini-3.8-flash` / `gemini-3.5-flash`) were blocked by `compatibilityGuard` while staying on `tier 1` was blocked by mandatory floors (`tier >= 2`). With OpenRouter removed, `v0.4.0` **refused to silently downgrade** and emitted `policy-no-eligible-model` (`replayed: null`) across all `57` turns (`0` floor violations). |

**Operational lesson:** Removing OpenRouter without adding a non-Google `tier >= 2` provider leaves sessions with prior `gemini-3.1-flash-lite` tool calls unable to escalate safely while honoring `tier >= 2` floors. Explicitly failing closed (`policy-no-eligible-model`) surfaces this provisioning gap instead of masking a policy violation.

---

## 4. Candidate Policy 2 — Tight Cost Ceiling & Faster Step-Down (`v0.4.0` Baseline)

**Policy change:** Lower `costCeilingUsdPerTask` from `$2.50` to `$0.01` and lower `stepDown.requireConsecutiveProgressTurns` from `2` to `1`.

- **Observed `--mode v04` output:** `total = 87`, `changed = 1`, `floorViolations = 0`, `compatibilityActivations = 1`, `coldCacheChanges = 0`, `estimatedCostDeltaUsd = -0.014557`.
- **Explanation:** The `1` diff is solely `v0.4.0`'s compatibility-guard fix on `588e550e`. Lowering the cost ceiling (`$0.01`) and step-down patience (`1` turn) changed **`0` additional decisions**, because `pyinfra` crossed `$0.01` at turn 6 while already on tier-1 `flash-lite`, `fusesoc` remained on tier-1 `flash-lite`, and `hermes-webui` (`$0.0160`) had `sensitive = true`, which `cost-ceiling-cap` explicitly protects above `sensitiveMinimumTier = 2`.
