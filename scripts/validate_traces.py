#!/usr/bin/env python3
"""Validate routed-harness decision JSONL records."""
import json
import sys
from pathlib import Path

REQUIRED = {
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


def main(path: str) -> int:
    errors = []
    rows = []
    for lineno, line in enumerate(Path(path).read_text().splitlines(), 1):
        if not line.strip():
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError as exc:
            errors.append(f"line {lineno}: invalid JSON: {exc}")
            continue
        rows.append(rec)
        missing = sorted(REQUIRED - set(rec))
        if missing:
            errors.append(f"line {lineno}: missing {missing}")
    ids = [r.get("decisionId") for r in rows if r.get("decisionId")]
    if len(ids) != len(set(ids)):
        errors.append("duplicate decisionId values found")
    print(f"records={len(rows)} errors={len(errors)}")
    for error in errors:
        print(error)
    return 1 if errors else 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("usage: validate_traces.py traces/decisions.jsonl", file=sys.stderr)
        raise SystemExit(2)
    raise SystemExit(main(sys.argv[1]))
