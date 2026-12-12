#!/usr/bin/env python3
"""Validate CLAIMS.md, historical & prospective predictions, Brier math, and potential retrospective edits."""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any


def extract_markdown_table_rows(md_text: str, header_prefix: str) -> list[list[str]]:
    lines = md_text.splitlines()
    rows: list[list[str]] = []
    in_table = False
    for line in lines:
        if line.startswith(header_prefix):
            in_table = True
            continue
        if in_table:
            if not line.strip().startswith("|"):
                break
            if re.match(r"^\|\s*---", line):
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            rows.append(cells)
    return rows


def check_claims_table(claims_path: Path, root: Path) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    errors: list[str] = []
    manual_flags: list[str] = []
    claims: list[dict[str, Any]] = []
    text = claims_path.read_text()
    rows = extract_markdown_table_rows(text, "| ID | Exact Claim |")
    if not rows:
        errors.append(f"{claims_path}: no claims table found")
        return claims, errors, manual_flags

    seen_ids: set[str] = set()
    for idx, cells in enumerate(rows, 1):
        if len(cells) < 10:
            errors.append(f"{claims_path} row {idx}: expected 10 columns, got {len(cells)}")
            continue
        cid_raw, claim_text, version, orig_conf_raw, evidence, contra, limitations, method, status, just_conf_raw = cells[:10]
        cid = cid_raw.strip("`* ")
        if not re.match(r"^C\d+$", cid):
            errors.append(f"{claims_path} row {idx}: invalid or missing claim identifier '{cid_raw}'")
        elif cid in seen_ids:
            errors.append(f"{claims_path}: duplicate claim identifier {cid}")
        seen_ids.add(cid)

        if not version:
            errors.append(f"{cid}: missing version attribution")
        if not evidence or evidence.lower() in ("none", "n/a", "-"):
            errors.append(f"{cid}: missing supporting evidence")

        for label, val in (("Orig Conf", orig_conf_raw), ("Justified Conf", just_conf_raw)):
            m = re.search(r"([0-9]+(?:\.[0-9]+)?)", val)
            if not m:
                errors.append(f"{cid}: missing numeric {label}: '{val}'")
            else:
                num = float(m.group(1))
                if not (0.0 <= num <= 1.0):
                    errors.append(f"{cid}: {label} out of [0,1] bounds: {num}")

        # Verify cited existing workspace file paths in evidence
        for fp in re.findall(r"(?:src|tests|scripts|policy|evaluations)/[A-Za-z0-9_./-]+\.(?:jsonl|json|ts|mjs|cjs|py|md)", evidence):
            if not (root / fp).exists():
                errors.append(f"{cid}: referenced evidence file does not exist: {fp}")

        # Heuristic semantic contradiction checks for manual review
        just_m = re.search(r"([0-9]+(?:\.[0-9]+)?)", just_conf_raw)
        just_val = float(just_m.group(1)) if just_m else 0.0
        status_lower = status.lower()
        claim_lower = claim_text.lower()
        is_unqualified_holds = status_lower.strip() == "holds"
        if just_val >= 0.90 and (
            ("unverified" in limitations.lower() and "unverified" not in claim_lower)
            or ("synthetic" in limitations.lower() and "synthetic" not in claim_lower)
            or ("underpowered" in limitations.lower() and "narrow" not in claim_lower and "n=" not in claim_lower)
        ):
            manual_flags.append(
                f"{cid}: high confidence ({just_val:.2f}) coexists with undisclosed limitation ('{limitations[:80]}...') — verify claim scope"
            )
        if is_unqualified_holds and contra.lower() not in (
            "none found on unit inputs.",
            "none observed on `pi-ai@1.8.0`.",
            "none observed on `pi-coding-agent@1.8.0`.",
            "none on static schema validation.",
        ):
            manual_flags.append(
                f"{cid}: unqualified status '{status}' while Contradictory Evidence notes caveats ('{contra[:70]}...') — scope the Status/Claim"
            )

        claims.append({"id": cid, "version": version, "justifiedConfidence": just_val, "status": status})

    return claims, errors, manual_flags


def check_brier_tables(root: Path) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    report: dict[str, Any] = {}

    # 1. Historical PREDICTIONS.md + FAILURES.md
    pred_hist_text = (root / "PREDICTIONS.md").read_text()
    failures_text = (root / "FAILURES.md").read_text()
    hist_pred_rows = extract_markdown_table_rows(pred_hist_text, "| Scenario ID | Scenario Title |")
    fail_rows = extract_markdown_table_rows(failures_text, "| Scenario ID | Predicted")

    pred_probs: dict[str, float] = {}
    for c in hist_pred_rows:
        sid = c[0].strip("` ")
        if sid in pred_probs:
            errors.append(f"PREDICTIONS.md: duplicate scenario ID {sid}")
        pred_probs[sid] = float(c[2])

    sq_errs_hist: list[float] = []
    seen_fail: set[str] = set()
    for c in fail_rows:
        sid = c[0].strip("` ")
        if sid in seen_fail:
            errors.append(f"FAILURES.md: duplicate historical scenario ID {sid}")
        seen_fail.add(sid)
        p = float(c[1])
        ym = re.search(r"`?([01])`?", c[2])
        if not ym:
            errors.append(f"FAILURES.md: missing binary outcome for {sid}: '{c[2]}'")
            continue
        y = int(ym.group(1))
        if sid in pred_probs and abs(p - pred_probs[sid]) > 1e-6:
            errors.append(f"FAILURES.md vs PREDICTIONS.md probability mismatch for {sid}: {p} vs {pred_probs[sid]}")
        sq_errs_hist.append((p - y) ** 2)

    if set(pred_probs) != seen_fail:
        errors.append(f"Historical prediction/outcome ID mismatch: {set(pred_probs)} vs {seen_fail}")

    hist_brier = sum(sq_errs_hist) / len(sq_errs_hist) if sq_errs_hist else 0.0
    if "0.2742" not in failures_text or abs(hist_brier - 0.2742) > 0.0002:
        errors.append(f"Historical Brier recalculation mismatch: computed {hist_brier:.4f}, expected 0.2742")
    report["historical"] = {"n": len(sq_errs_hist), "recalculatedBrier": round(hist_brier, 4)}

    # 2. Prospective PREDICTIONS_V040.md + RESULTS_V040.md
    pv4_text = (root / "PREDICTIONS_V040.md").read_text()
    rv4_text = (root / "RESULTS_V040.md").read_text()
    pv4_rows = extract_markdown_table_rows(pv4_text, "| Event ID |")
    rv4_rows = extract_markdown_table_rows(rv4_text, "| Event ID |")

    pv4_probs: dict[str, float] = {}
    for c in pv4_rows:
        eid = c[0].strip("` ")
        if eid in pv4_probs:
            errors.append(f"PREDICTIONS_V040.md: duplicate event ID {eid}")
        pv4_probs[eid] = float(c[2])

    sq_errs_v4: list[float] = []
    seen_rv4: set[str] = set()
    for c in rv4_rows:
        eid = c[0].strip("` ")
        if eid.lower() == "**total (`n = 4`)**" or not eid.startswith("v040-"):
            continue
        if eid in seen_rv4:
            errors.append(f"RESULTS_V040.md: duplicate event ID {eid}")
        seen_rv4.add(eid)
        p = float(c[1])
        ym = re.search(r"([01])", c[3])
        if not ym:
            errors.append(f"RESULTS_V040.md: missing binary outcome for {eid}: '{c[3]}'")
            continue
        y = int(ym.group(1))
        if eid in pv4_probs and abs(p - pv4_probs[eid]) > 1e-6:
            errors.append(f"RESULTS_V040.md vs PREDICTIONS_V040.md mismatch for {eid}: {p} vs {pv4_probs[eid]}")
        sq_errs_v4.append((p - y) ** 2)

    if set(pv4_probs) != seen_rv4:
        errors.append(f"Prospective prediction/outcome ID mismatch: {set(pv4_probs)} vs {seen_rv4}")

    prosp_brier = sum(sq_errs_v4) / len(sq_errs_v4) if sq_errs_v4 else 0.0
    if "0.0366" not in rv4_text or abs(prosp_brier - 0.0366) > 0.0002:
        errors.append(f"Prospective Brier recalculation mismatch: computed {prosp_brier:.4f}, expected 0.0366")
    report["prospective"] = {"n": len(sq_errs_v4), "recalculatedBrier": round(prosp_brier, 4)}
    return report, errors


def check_retrospective_edits(root: Path) -> tuple[dict[str, Any], list[str]]:
    errors: list[str] = []
    info: dict[str, Any] = {}
    try:
        pred_last = subprocess.check_output(
            ["git", "log", "-n", "1", "--format=%H %ct %cI", "--", "PREDICTIONS.md"],
            cwd=root,
            text=True,
        ).strip()
        results_last = subprocess.check_output(
            ["git", "log", "-n", "1", "--format=%H %ct %cI", "--", "RESULTS.md"],
            cwd=root,
            text=True,
        ).strip()
        pv4_last = subprocess.check_output(
            ["git", "log", "-n", "1", "--format=%H %ct %cI", "--", "PREDICTIONS_V040.md"],
            cwd=root,
            text=True,
        ).strip()
        rv4_last = subprocess.check_output(
            ["git", "log", "-n", "1", "--format=%H %ct %cI", "--", "RESULTS_V040.md"],
            cwd=root,
            text=True,
        ).strip()
        info = {"PREDICTIONS.md": pred_last, "RESULTS.md": results_last, "PREDICTIONS_V040.md": pv4_last, "RESULTS_V040.md": rv4_last}
        if pred_last and results_last and int(pred_last.split()[1]) > int(results_last.split()[1]):
            errors.append("PREDICTIONS.md was modified AFTER RESULTS.md (potential retrospective edit)")
        if pv4_last and rv4_last and int(pv4_last.split()[1]) > int(rv4_last.split()[1]):
            errors.append("PREDICTIONS_V040.md was modified AFTER RESULTS_V040.md (potential retrospective edit)")
    except Exception as exc:
        errors.append(f"git history check failed: {exc}")
    return info, errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate CLAIMS.md, predictions, Brier scores, and git preregistration.")
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--json", action="store_true", help="Print JSON-only report")
    args = parser.parse_args()

    claims, claim_errs, manual_flags = check_claims_table(args.root / "CLAIMS.md", args.root)
    brier_report, brier_errs = check_brier_tables(args.root)
    git_info, git_errs = check_retrospective_edits(args.root)

    errors = claim_errs + brier_errs + git_errs
    payload = {
        "ok": len(errors) == 0,
        "claimsChecked": len(claims),
        "brier": brier_report,
        "gitTimestamps": git_info,
        "errors": errors,
        "manualReviewFlags": manual_flags,
    }
    if args.json:
        print(json.dumps(payload, indent=2))
    else:
        print(
            f"validate_claims: ok={payload['ok']} claims={len(claims)} "
            f"hist_brier={brier_report['historical']['recalculatedBrier']:.4f} "
            f"prosp_brier={brier_report['prospective']['recalculatedBrier']:.4f} "
            f"errors={len(errors)} manual_flags={len(manual_flags)}"
        )
        for err in errors:
            print(f"ERROR: {err}")
        for flag in manual_flags:
            print(f"REVIEW: {flag}")
        print(json.dumps(payload, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
