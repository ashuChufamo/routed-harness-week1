# Submission Version Audit (`SUBMISSION_VERSION_AUDIT.md`)

P0 investigation into why the second Tenx grading pass (`78/100`, down from `84/100` pre-interview) flagged defects already fixed on local development branch `v0.4.0-post-eval` (`eaee8cd`).

---

## 1. Git Branch, Tag & Remote Telemetry (Directly Observed)

Inspecting local refs and querying `git ls-remote origin` (`https://github.com/ashuChufamo/routed-harness-week1.git`) shows:

| Ref / Pointer | Commit SHA | Timestamp (Committer) | Upstream / Remote Status (`origin`) | Contents / Purpose |
|---|---|---|---|---|
| `main` | `b38d2b0b449f15e2c60937b51e6a094dba8ce08e` | `2026-12-12` (after `711bb43`) | **Pushed (`origin/main` & `origin/HEAD`)** | Frozen Week 1 submission (`v0.3.0`), clean `runs/{A,B,Best}/`, `traces/decisions.jsonl`, `smoke-artifacts/` |
| Tag `v0.3.0-frozen` | `5a43fe39921c7fce4058f02468d104047b7d35f7` | `2026-12-11T20:39:37+03:00` | **Pushed (`refs/tags/v0.3.0-frozen`)** | Pre-held-out `HELDOUT.md` + frozen `src/` & `policy/` |
| `v0.4.0-post-eval` | `eaee8cde7422db77ec57aac6ae90081ab8dca03a` | `2026-12-12T13:47:23+03:00` | **NOT pushed (local only)** | `v0.4.0` cold-cache economics, fallback floor fix, Gemini compat guard, unseen/regression runs, `FINAL_AUDIT.md` |
| Preregistration commit (`v0.4.0`) | `ca920b2050784caa9d9635277f72a14be8d41a19` | `2026-12-12T13:32:46+03:00` | **NOT pushed (local only)** | Code fixes + `PREDICTIONS_V040.md` committed before `v0.4.0` containers |
| `v0.4.1-remediation` | *(this branch, from `eaee8cd`)* | `2026-12-12` | Local remediation branch | Fail-closed blocked-trace completeness, strict `evaluate_runs.py`, `validate_claims.py`, full audit docs |

### Evidence vs. Inference on What Tenx Graded
- **Directly verified facts:**
  1. `git ls-remote origin` lists **only** two refs on GitHub (`https://github.com/ashuChufamo/routed-harness-week1.git`): `refs/heads/main -> b38d2b0` and `refs/tags/v0.3.0-frozen -> 5a43fe3`.
  2. Commits `ca920b2` (`v0.4.0` fixes) and `eaee8cd` (`v0.4.0` evaluation & docs) exist strictly locally and were never pushed to `origin`.
  3. The Tenx portal feedback explicitly names three properties that hold **only** on `b38d2b0` (`main`), not `eaee8cd`:
     - *"does not include an explicit rule to prefer switching simply because the cache is cold"* -> `v0.3.0` (`b38d2b0`) lacked `switchEconomics` / `cold-cache-switch-allowed`; `v0.4.0` (`ca920b2`) implements it.
     - *"your claim that the router blocks and traces a decision whenever no compliant model exists is not supported by the submitted code. There is also an allowlist fallback path that can bypass sensitive or failure floors"* -> `b38d2b0` had the early `enforceFloors` return (`KNOWN_GAPS.md #2`) and lacked `PolicyViolationError` + `policy-no-eligible-model`; `ca920b2` resolved it.
     - *"at least one 0.95-confidence sensitive-floor claim overstates robustness"* -> `b38d2b0:CLAIMS.md` line 9 assigned `0.95` to sensitive-path floors.
- **Exact commit conclusion (fact + stated limit):** While Tenx's backend fetch timestamp/SHA is not shown in UI feedback, **`b38d2b0` (`origin/main`) is the ONLY non-tag HEAD on GitHub and matches 100% of every code/doc defect cited by the grader.** Therefore, the grader almost certainly cloned `origin/main` at `b38d2b0` (cannot inspect server-side clone logs directly, so exact SHA fetch inside Tenx backend is inferred from `git ls-remote origin` + verbatim defect match).

---

## 2. Structural Comparison: `b38d2b0` (`origin/main`) vs. `eaee8cd` (`v0.4.0-post-eval`) vs. `v0.4.1-remediation`

| File / Area | `b38d2b0` (`origin/main` — Graded) | `eaee8cd` (`v0.4.0-post-eval`) | `v0.4.1-remediation` |
|---|---|---|---|
| **Cold-cache policy** | Single threshold (`$0.01`, `8%`) regardless of warmth | `switchEconomics` (`warm` `$0.01/8%`, `cold` `$0.00/2%`), 5 cache states, `cold-cache-switch-allowed` / `cold-cache-stay` | Verified + controlled warm-vs-cold & zero-denominator regression tests |
| **Floor fallback (`enforceFloors`)** | Early-returned tier 1 (`defaultMinimumTier`) when `!suggested` (bypassed `sensitive`/`failure` floors) | Computes `computeMandatoryFloors` before fallback; `assertPolicyInvariants` + `PolicyViolationError` | All blocked paths (`enforceFloors`, ceiling, compat, invariants, Pi registry miss, `subtask`) emit structured blocked traces (`violatedConstraints`, `rejectedCandidates`) |
| **Gemini 3 `thought_signature`** | Crashed live at `copier` `588e550e` (HTTP 400) | `hasIncompatibleGoogleToolHistory` + `compatibilityGuard` (`16` live activations, `0` crashes) | Unchanged working guard + `rejectedCandidates` per-candidate diagnostics |
| **Docs vs. Submitted Code** | `KNOWN_GAPS.md #2` on `b38d2b0` honestly disclosed the fallback bug; `CLAIMS.md` still scored `0.95` on sensitive floors. During Interview 2, spoken answers described `v0.4.0` functions (`computeMandatoryFloors`, `assertPolicyInvariants`, blocking trace) absent from `b38d2b0` — causing the score drop from `84` -> `78` (`Policy and engines: 3/5`). | `IMPROVEMENTS.md`, `INTERVIEW_CLARIFICATIONS.md`, `FINAL_AUDIT.md`, `RESULTS_V040.md` | Adds all 8 requested audit reports + `scripts/validate_claims.py` + strict `scripts/evaluate_runs.py` |
| **Frozen Held-Out Evidence** | `HELDOUT.md`, `PREDICTIONS.md` (`0.2742`), `RESULTS.md`, `runs/`, `traces/decisions.jsonl` | Identical (`0` byte diff) | Identical (`0` byte diff) |

## 3. Root Inconsistency Found Across Submitted Files (`b38d2b0`)
- On `b38d2b0`, `CLAIMS.md` line 9 gave `0.95` confidence to sensitive-path floors even though `REPLAY.md` line 22 and `KNOWN_GAPS.md` line 4 in the **same commit** documented that `enforceFloors` bypassed `sensitiveMinimumTier = 2` on `56/87` Candidate 1 decisions (`allowed-model-fallback`). Additionally, spoken interview Question 2 cited `v0.4.0` remediation names (`computeMandatoryFloors`, `assertPolicyInvariants`) while GitHub `origin/main` still served `b38d2b0`.
