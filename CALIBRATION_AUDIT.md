# Calibration Audit (`CALIBRATION_AUDIT.md`)

Independent audit of historical predictions, prospective `v0.4.0` pre-registered predictions, claim confidence adjustments, and automated validation (`scripts/validate_claims.py`).

---

## 1. Frozen Historical Evaluation (`PREDICTIONS.md` -> `runs/` & `traces/decisions.jsonl`)

### Git Timestamp Integrity (Verified)
- `PREDICTIONS.md` finalized probabilities at commit **`6001e3c`** (`2026-12-11T20:21:06+03:00`).
- Held-out task list `HELDOUT.md` committed at **`5a43fe3`** (`2026-12-11T20:39:37+03:00`, `18m` after `PREDICTIONS.md`).
- Held-out `RESULTS.md` and `runs/{A,B,Best}` committed at **`711bb43`** (`2026-12-12T12:33:13+03:00`).
- Zero retrospective modifications have been made to `PREDICTIONS.md` (`git diff b38d2b0 -- PREDICTIONS.md HELDOUT.md` = `0` bytes).

### Recalculated Historical Brier Score ($N = 3$)
$$BS = \frac{1}{N}\sum_{i=1}^{N}(p_i - y_i)^2$$

| Scenario ID | $p_i$ | Realized $y_i$ | $(p_i - y_i)^2$ | Historical Observation |
|---|---:|---:|---:|---|
| `copperline-429-storm` | `0.70` | `1` | `0.0900` | Observed on OpenRouter `50/day` (`hermes-webui` `ea34c605`) & Google free tier (`A` `429`/`503`, `B` `429`). |
| `copperline-router-release` | `0.15` | `1` | **`0.7225`** | Observed on `copier-2646` decision `588e550e` (Pi `1.8.0` stripped `thoughtSignature`, Gemini HTTP 400). |
| `copperline-stale-key` | `0.10` | `0` | `0.0100` | Fresh container env per trial prevented stale-key incidents (`0` occurrences across `15` trials). |

$$\text{Historical } BS = \frac{0.0900 + 0.7225 + 0.0100}{3} = \frac{0.8225}{3} = \mathbf{0.2742}$$

### Calibration Postmortem
- **`copperline-router-release` contributed `87.8%` (`0.7225 / 0.8225`) of total historical squared error.**
- Why `0.15` was underpredicted: pre-run `fauxProvider` (`test-midrun-model-change.mjs`) and `gemini-3.1-flash-lite` single-model `smoke` runs never exercised a multi-turn Gemini 3 model-ID switch carrying signed `toolCall` blocks.
- Statistical limit: with $N = 3$, one miss changes $BS$ by up to $0.3333$; historical $0.2742 > 0.25$ stands as honest pre-registered evidence and is **never adjusted retroactively**.

---

## 2. Prospective `v0.4.0` Protocol (`PREDICTIONS_V040.md` -> `evaluations/v0.4.0/`)

### Pre-Registration Proof (Verified via Git & Trial Start Timestamps)
- `PREDICTIONS_V040.md` committed in **`ca920b2`** at **`2026-12-12T13:32:46+03:00`** (`10:32:46 UTC`).
- Independent `subtask-dev-check` container started at **`2026-12-12T10:33:17Z`** (`31s` *after* commit `ca920b2`).
- Held-out `v0.4.0` regression job (`2026-12-12__13-34-53`) started at **`10:34:53Z`** (`2m 7s` *after* `ca920b2`).

### Prospective Brier Score ($N = 4$) vs. Uniform Reference ($p_0 = 0.50$)
| Event ID | $p_i$ | $y_i$ | Model $(p_i - y_i)^2$ | Ref $(0.50 - y_i)^2$ |
|---|---:|---:|---:|---:|
| `v040-copier-compat-guard` | `0.90` | `1` | `0.0100` | `0.2500` |
| `v040-quota-429-on-escalated` | `0.92` | `1` | `0.0064` | `0.2500` |
| `v040-fusesoc-regression-pass` | `0.70` | `1` | `0.0900` | `0.2500` |
| `v040-unseen-subtask-live` | `0.80` | `1` | `0.0400` | `0.2500` |

$$\text{Prospective } BS = \frac{0.0100 + 0.0064 + 0.0900 + 0.0400}{4} = \frac{0.1464}{4} = \mathbf{0.0366} \quad (\text{vs. Uniform Ref } \mathbf{0.2500})$$

*Scope qualification:* Both $N = 3$ (historical `0.2742`) and $N = 4$ (prospective `0.0366`) are small samples; furthermore, two prospective events (`v040-quota-429-on-escalated` and `v040-copier-compat-guard`) were strongly informed by pre-run `/api/v1/key` telemetry and copier unit reproduction before execution. They are reported separately and never replace `0.2742`.

---

## 3. Automated Validation (`scripts/validate_claims.py`)
`python3 scripts/validate_claims.py --json` automatically verified on commit:
- `claimsChecked = 12` (`C1–C12` unique, bounds `[0, 1]`, version tags present, all cited repo paths exist)
- `historical.recalculatedBrier = 0.2742` (`n = 3`) & `prospective.recalculatedBrier = 0.0366` (`n = 4`)
- Git chronological commit order verified (`0` retrospective prediction edits)
- `4` manual review flags emitted for `C3`, `C4`, `C9`, `C10` ensuring scope limitations (`cacheWrite=0` live, caller-provided `spec`, Turn-1 overhead variance, snapshot replay scope) remain explicitly stated.
