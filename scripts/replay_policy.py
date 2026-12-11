#!/usr/bin/env python3
"""Replay a candidate router policy JSON against recorded decision JSONL traces."""
import argparse
import json
from pathlib import Path
from typing import Any


def pick_minimum_tier(models: list[dict[str, Any]], min_tier: int) -> dict[str, Any]:
    eligible = [m for m in models if m.get("tier", 1) >= min_tier]
    if not eligible:
        return max(models, key=lambda m: (m.get("tier", 1), m.get("inputUsdPerMillion", 0.0)))
    return min(eligible, key=lambda m: (m.get("tier", 1), m.get("inputUsdPerMillion", 0.0)))


def replay_record(rec: dict[str, Any], policy: dict[str, Any]) -> dict[str, Any]:
    features = (rec.get("engineInputs") or {}).get("features") or {}
    suggestion = dict(rec.get("engineOutput") or {})
    models = policy["models"]
    by_key = {(m["provider"], m["modelId"]): m for m in models}
    floors = policy["floors"]

    sensitive = bool(features.get("sensitive"))
    failing = (
        features.get("failingTests", 0) > 0
        or features.get("failedCommands", 0) >= 2
        or features.get("repeatedEditRegions", 0) >= 2
        or features.get("turnsWithoutProgress", 0) >= 3
    )
    min_tier = max(
        floors["defaultMinimumTier"],
        policy["stepDown"]["neverBelowTier"],
        floors["sensitiveMinimumTier"] if sensitive else 0,
        floors["failedStepUpMinimumTier"] if failing else 0,
    )

    chosen = by_key.get((suggestion.get("provider"), suggestion.get("modelId")))
    rule = "engine-suggestion-allowed"
    if not chosen:
        chosen = pick_minimum_tier(models, floors["defaultMinimumTier"])
        rule = "allowed-model-fallback"
    elif chosen["tier"] < min_tier:
        chosen = pick_minimum_tier(models, min_tier)
        rule = "sensitive-path-floor" if sensitive else "failure-step-up-floor"

    if features.get("cumulativeCostUsd", 0.0) >= policy["costCeilingUsdPerTask"] and not sensitive:
        chosen = pick_minimum_tier(models, max(floors["defaultMinimumTier"], policy["stepDown"]["neverBelowTier"]))
        rule = "cost-ceiling-cap"

    prev = rec.get("previous")
    if rec.get("level") == "session" and prev:
        prev_model = by_key.get((prev.get("provider"), prev.get("modelId")))
        if rec.get("requestReason") == "retry" and policy.get("noSwitchRetry", True) and prev_model:
            chosen = prev_model
            rule = "no-switch-retry"
        elif (
            prev_model
            and chosen["tier"] < prev_model["tier"]
            and features.get("consecutiveProgressTurns", 0) < policy["stepDown"]["requireConsecutiveProgressTurns"]
            and rule != "cost-ceiling-cap"
        ):
            chosen = prev_model
            rule = "step-down-progress-gate"

    return {
        "decisionId": rec.get("decisionId"),
        "original": rec.get("selected"),
        "replayed": {"provider": chosen["provider"], "modelId": chosen["modelId"]},
        "originalRule": rec.get("policyRuleFired"),
        "replayedRule": rule,
        "changed": (rec.get("selected") or {}).get("modelId") != chosen["modelId"]
        or (rec.get("selected") or {}).get("provider") != chosen["provider"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Replay a candidate policy over decision traces.")
    parser.add_argument("--traces", type=Path, default=Path("traces/decisions.jsonl"))
    parser.add_argument("--policy", type=Path, default=Path("policy/router-policy.json"))
    args = parser.parse_args()

    policy = json.loads(args.policy.read_text())
    rows = [json.loads(line) for line in args.traces.read_text().splitlines() if line.strip()]
    replayed = [replay_record(r, policy) for r in rows]
    changed = [r for r in replayed if r["changed"]]
    print(json.dumps({"total": len(replayed), "changed": len(changed), "diffs": changed[:10]}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
