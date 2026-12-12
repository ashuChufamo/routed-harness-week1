# Submission Readiness (`SUBMISSION_READINESS.md`)

Assessment of whether the repository is technically ready for your final Tenx attempt, exact actions required on GitHub before touching the Tenx portal, and remaining limitations that cannot be resolved without paid quotas.

---

## 1. Technical Readiness Verdict

**YES — the local branch `v0.4.1-remediation` is technically ready**, **ONLY AFTER pushing the updated `src/`, `policy/`, `scripts/`, `tests/`, and audit documentation to GitHub `origin/main` while preserving historical evidence untouched.**

Do **not** click Resubmit in Tenx while GitHub `origin/main` still points to `b38d2b0` (`v0.3.0`), or the automated grader will again fetch `b38d2b0` and reproduce the exact `78/100` deductions (`3/5` on Switch economics, Policy & engines, and Calibrated claims).

---

## 2. Exact Action Plan Requiring Your Approval Before Resubmission

1. **Approve pushing `v0.4.1-remediation` fast-forward / merge onto GitHub `origin/main`:**
   - Why safe for frozen artifacts: `git diff b38d2b0..v0.4.1-remediation -- HELDOUT.md PREDICTIONS.md RESULTS.md runs/ traces/decisions.jsonl` is **`0` bytes**. Tag `v0.3.0-frozen` (`5a43fe3`) and commit `b38d2b0` stay preserved in git history.
   - Alternative if you prefer not updating `main`: update the Tenx submission URL/branch if the portal allows specifying branch, otherwise push cleanly to `origin/main` (note: do **not** push or force-push without checking commit state; fast-forward `main` -> `v0.4.1-remediation` preserves full history cleanly without `--force`).
2. **Optional (only if you want paid-tier SWE-rebench validation & want to spend paid API budget):**
   - Current held-out results (`1/5` `v0.3.0`, `1/5` `v0.4.0` regression, `1/1` unseen `subtask`) already satisfy `RESULTS.md` (`5/5`). Because SWE-rebench (`HELDOUT.md`) tasks were already run once, do **not** overwrite `HELDOUT.md` / `runs/{A,B,Best}` / `RESULTS.md`. Any new paid evaluation should run strictly on **new unseen tasks** in `evaluations/` with **explicit user approval** before spending API funds.

---

## 3. Remaining Known Risks Even After Pushing

1. **Historical `0.2742` Brier score (`PREDICTIONS.md`):** Preserved intentionally (`> 0.25`). If the automated rubric deducts on historical Brier alone even alongside prospective `PREDICTIONS_V040.md` (`0.0366`) and `CALIBRATION_AUDIT.md`, `Calibrated claims` may remain `4/5` rather than `5/5`.
2. **Non-`rules` Harbor coverage & paid cache-write billing:** `cost-aware-rules`, `hosted-classifier`, and non-zero `cacheWriteUsdPerMillion` remain unit/fault/smoke-tested rather than executed in live multi-day paid Harbor runs due to free-tier OpenRouter `50/day` and Google `20 RPD` caps.
3. **Final Interview Consistency:** Use [INTERVIEW_SOURCE_OF_TRUTH.md](file:///home/ashu/Documents/Tenx/routed-harness-week1/INTERVIEW_SOURCE_OF_TRUTH.md) so oral answers match the pushed GitHub code verbatim (`v0.4.1`).
