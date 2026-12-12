#!/usr/bin/env python3
"""Validate routed-harness decision JSONL records (v0.3.0 and v0.4.0 backward-compatible)."""
import json
import re
import sys
from pathlib import Path

SECRET_RE = re.compile(r"(sk-or-v1-|AIzaSy|AQ\.Ab8RN|Ashu@)")

REQUIRED_V03 = {
    "schemaVersion",
    "decisionId",
    "timestamp",
    "level",
    "engineName",
    "engineVersion",
    "policyVersion",
    "requestReason",
    "engineInputs",
    "engineOutput",
    "policyRuleFired",
    "selected",
    "stayEstimate",
    "switchEstimate",
    "cacheState",
}

REQUIRED_V04_EXTRA = {
    "prefixTokens",
    "estimatedCacheLossUsd",
    "expectedSavingsUsd",
    "expectedSavingsRatio",
    "decisionRule",
    "overrideReason",
}


def validate_records(path: Path) -> tuple[int, list[str]]:
    errors: list[str] = []
    rows: list[dict] = []
    for lineno, line in enumerate(path.read_text().splitlines(), 1):
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"line {lineno}: invalid JSON: {exc}")
            continue
        rows.append(rec)
        missing = sorted(REQUIRED_V03 - set(rec))
        if missing:
            errors.append(f"line {lineno}: missing {missing}")
        ver = str(rec.get("policyVersion") or "")
        if ver.startswith("0.4"):
            missing_v04 = sorted(REQUIRED_V04_EXTRA - set(rec))
            if missing_v04:
                errors.append(f"line {lineno}: missing v0.4.0 fields {missing_v04}")
            cs = rec.get("cacheState") or {}
            if "state" not in cs:
                errors.append(f"line {lineno}: cacheState missing 'state'")
            for est_key in ("stayEstimate", "switchEstimate"):
                est = rec.get(est_key) or {}
                for field in ("cacheReadTokens", "cacheWriteTokens", "cacheWriteCostUsd", "totalCostUsd"):
                    if field not in est:
                        errors.append(f"line {lineno}: {est_key} missing '{field}'")

        if rec.get("taskOutcome") == "blocked":
            for bfield in ("blockedReason", "violatedConstraints", "rejectedCandidates"):
                if bfield not in rec:
                    errors.append(f"line {lineno}: blocked trace missing '{bfield}'")
        if SECRET_RE.search(line):
            errors.append(f"line {lineno}: potential credential/secret detected in trace record")

    ids = [r.get("decisionId") for r in rows if r.get("decisionId")]
    if len(ids) != len(set(ids)):
        errors.append("duplicate decisionId values found")
    return len(rows), errors


def main(path: str) -> int:
    total, errors = validate_records(Path(path))
    print(f"records={total} errors={len(errors)}")
    for error in errors:
        print(error)
    return 1 if errors else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: validate_traces.py traces/decisions.jsonl", file=sys.stderr)
        raise SystemExit(2)
    raise SystemExit(main(sys.argv[1]))
