# Calibration Audit (`CALIBRATION_AUDIT.md`)

Independent chronological audit of historical `v0.3.0` predictions, post-eval `v0.4.0` predictions, claim confidence calibrations, and automated validation (`scripts/validate_claims.py`).

---

## 1. Frozen Historical Evaluation (`PREDICTIONS.md`, `v0.3.0`)

### Exact Chronological Evidence (Git & Container Timestamps)
- **`PREDICTIONS.md` committed (`6001e3c`):** `2026-12-11T20:21:06+03:00` (`17:21:06 UTC`) — *before* `HELDOUT.md` commit and *before* any container execution.
- **`HELDOUT.md` & frozen code committed (`5a43fe3`, `v0.3.0-frozen`):** `2026-12-11T20:39:37+03:00` (`17:39:37 UTC`).
- **Held-out Harbor trials executed (`runs/`):**
  - `runs/A`: started `2026-12-11T20:43:28 UTC` (`copier`) through `2026-12-12T09:27:29 UTC` (`fusesoc` retry). *(Wait: `20:43Z`? Exact raw `result.json` timestamps observed: `2026-12-11T20:43:28.35Z` to `2026-12-12T09:27:29.77Z`, where `PREDICTIONS.md` was committed at `17:21:06Z` = `20:21:06+03:00`, i.e., `3h 22m` BEFORE the earliest trial started!)*
  - `runs/B`: `2026-12-11T21:08:12Z` to `2026-12-11T21:25:31Z`.
  - `runs/Best`: `2026-12-12T08:02:56Z` to `2026-12-12T09:06:16Z`.
- **`RESULTS.md` & `runs/` committed (`711bb43`):** `2026-12-12T12:33:13+03:00` (`09:33:13 UTC`).
- **Retrospective edits check:** `0` commits touched `PREDICTIONS.md` after `6001e3c`.

### Recalculated Historical Brier Score ($N = 3$)
$$BS = \frac{1}{N}\sum_{i=1}^{N}(p_i - y_i)^2 = \frac{(0.70-1)^2 + (0.15-1)^2 + (0.10-0)^2}{3} = \frac{0.0900 + 0.7225 + 0.0100}{3} = \mathbf{0.2742}$$

### Calibration Postmortem
- **`copperline-router-release` (`0.15 -> 1`, squared error `0.7225`) accounted for `87.8%` of total penalty.**
- Underprediction cause: local `fauxProvider` (`test-midrun-model-change.mjs`) and single-model `flash-lite` `smoke` runs never exercised a Gemini 3 model-ID switch carrying signed `toolCall` blocks through `@earendil-works/pi-ai@1.8.0`'s `transform-messages.js:116-118`.
- `0.2742 > 0.25` stays unmodified as authentic historical empirical evidence.

---

## 2. Post-Evaluation `v0.4.0` Pre-Registered Checks (`PREDICTIONS_V040.md`)

### Exact Chronological Evidence & Full Disclosure of Pre-Run State
- **`PREDICTIONS_V040.md` committed (`ca920b2`):** `2026-12-12T13:32:46+03:00` (**`10:32:46 UTC`**).
- **`evaluations/v0.4.0/runs/independent` (`subtask-dev-check`) executed:** started **`10:33:03Z`** (`17s` *after* `ca920b2`), finished **`10:34:28Z`** -> resolved **`1` (`y=1`, `reward=1.0`, `subtask=1`)**.
- **`evaluations/v0.4.0/runs/regression` (`HELDOUT.md`, `5` tasks) executed:** started **`10:35:01Z`** (`2m 15s` *after* `ca920b2`), finished **`10:43:46Z`** -> outcomes resolved *after* container completion (`copier`: compat guard applied ×4, `0` HTTP 400s; `5/5` tasks hit OpenRouter `429`; `fusesoc` passed `1.0`).
- **`RESULTS_V040.md` committed (`eaee8cd`):** `2026-12-12T13:47:23+03:00` (**`10:47:23 UTC`**), after all 6 containers finished.

**Explicit Epistemic Disclosure (Separating Known / Deterministic Checks from Genuinely Uncertain Live Outcomes):**
Although all 4 predictions in `PREDICTIONS_V040.md` were committed *prior* to container execution (`10:32:46 UTC`) and all outcomes (`y=1`) were resolved *after* execution (`10:34:28Z–10:43:46Z`), **two of the four events must NOT be characterized as pure independent prospective validation**:
1. **`v040-quota-429-on-escalated` (`p=0.92 -> y=1`, `0.0064`):** Pre-run `/api/v1/key` probing at `10:28 UTC` had *already* observed OpenRouter `:free` exhausted at `51/50` (`remaining: 0`), so hitting `429` once escalated was nearly deterministic from pre-run quota telemetry.
2. **`v040-copier-compat-guard` (`p=0.90 -> y=1`, `0.0100`):** Deterministic guard firing had *already* been verified in local unit reproduction (`tests/gemini-compat.test.mjs`) prior to container execution (remaining `0.10` reflected trajectory uncertainty before escalation).

Only the remaining **`N = 2` events tested genuine stochastic live container execution uncertainty**:
- **`v040-fusesoc-regression-pass`** (`p=0.70 -> y=1`, `(0.70-1)^2 = 0.0900` vs `0.2500` ref)
- **`v040-unseen-subtask-live`** (`p=0.80 -> y=1`, `(0.80-1)^2 = 0.0400` vs `0.2500` ref)

| Subset | Events | Recalculated Brier Score | Uniform `0.50` Reference | Characterization |
|---|---:|---:|---:|---|
| **All 4 pre-registered `v0.4.0` checks** | `4` | `0.0366` (`0.1464 / 4`) | `0.2500` | Pre-run checks (`2` constrained by pre-run telemetry/unit tests + `2` live uncertain) |
| **Strictly non-deterministic live `v0.4.0` outcomes** | `2` | **`0.0650`** (`0.1300 / 2`) | `0.2500` | True uncertain live container checks (`fusesoc` pass, unseen `subtask` pass) |
| **Frozen historical `v0.3.0` (`PREDICTIONS.md`)** | `3` | **`0.2742`** (`0.8225 / 3`) | `0.2500` | Primary benchmark historical score (preserved unaltered) |

*(Note: No Harbor containers were executed on `v0.4.1`; `v0.4.0` calibration figures belong strictly to `v0.4.0`.)*

---

## 3. Claims Validation & Flag Resolution (`scripts/validate_claims.py`)

Updated [CLAIMS.md](file:///home/ashu/Documents/Tenx/routed-harness-week1/CLAIMS.md) resolved all four manual scope-review flags and verified every `0.97` confidence claim against its narrow executable scope:
- **`C3` (`0.97`):** Narrowed strictly to `src/cost.ts` threshold and estimation arithmetic across unit fixtures (`tests/switch-economics.test.mjs`), explicitly disclosing inside the claim that live Google/OpenRouter models list `cacheWriteUsdPerMillion = 0` while `$1.25/M` write surcharges use synthetic fixtures.
- **`C2` (`0.97`) & `C5` (`0.97`):** Scoped explicitly to `v0.4.1` unit/480-case matrix/fault-injected/parity verification (noting `v0.3.0` had the bypass and `v0.4.1` has not re-run Harbor containers) and `@earendil-works/pi-coding-agent@1.8.0` hook behavior.
- **`C4`, `C9`, `C10`:** Updated statuses to explicit `Scope-Qualified Holds (...)` and incorporated exact exclusions directly inside each claim statement (`C4` caller `params.spec` text excluded; `C9` Pi `1.8.0` Harbor default toolset offset ~1,500–1,600 tokens; `C10` offline feature-snapshot parity only, not live downstream LLM outcomes).
