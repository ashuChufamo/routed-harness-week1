#!/usr/bin/env python3
"""Replay a candidate router policy JSON against recorded decision JSONL traces."""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


def is_google_gemini3_or_newer(provider: str, model_id: str) -> bool:
    if provider != "google":
        return False
    m = re.search(r"gemini(?:-live)?-(\d+)", model_id.lower())
    return bool(m and int(m.group(1)) >= 3)


def pick_minimum_tier(
    models: list[dict[str, Any]],
    min_tier: int,
    preferred_provider: str | None = None,
    compat_fn=None,
) -> dict[str, Any] | None:
    eligible = [m for m in models if m.get("tier", 1) >= min_tier and (compat_fn is None or compat_fn(m))]
    if not eligible:
        return None

    def sort_key(m: dict[str, Any]) -> tuple[int, float, int]:
        pref = 0 if (preferred_provider and m.get("provider") == preferred_provider) else 1
        return (int(m.get("tier", 1)), float(m.get("inputUsdPerMillion", 0.0)), pref)

    return min(eligible, key=sort_key)


def estimate_call_cost(
    model: dict[str, Any],
    prefix_tokens: int,
    cache_warm: bool,
    switching_overhead_usd: float = 0.0,
) -> float:
    new_in = max(256, int(prefix_tokens * 0.04))
    out_tok = 900
    cache_read = prefix_tokens if cache_warm else 0
    uncached = new_in if cache_warm else prefix_tokens + new_in
    cache_write = uncached
    return (
        (uncached / 1_000_000) * float(model.get("inputUsdPerMillion", 0.0))
        + (cache_read / 1_000_000) * float(model.get("cacheReadUsdPerMillion", 0.0))
        + (cache_write / 1_000_000) * float(model.get("cacheWriteUsdPerMillion", 0.0))
        + (out_tok / 1_000_000) * float(model.get("outputUsdPerMillion", 0.0))
        + switching_overhead_usd
    )


def has_incompatible_google_tool_history(
    level: str,
    origins: list[dict[str, Any]],
    target_provider: str,
    target_model_id: str,
) -> tuple[bool, str]:
    if level != "session":
        return False, "subtask runs in isolated context"
    if not is_google_gemini3_or_newer(target_provider, target_model_id):
        return False, "target does not enforce Gemini 3 thought_signature on history"
    if not origins:
        return False, "no prior assistant toolCall blocks"
    for origin in origins:
        if (
            origin.get("provider") != target_provider
            or origin.get("modelId") != target_model_id
            or not origin.get("hasThoughtSignature", False)
        ):
            return (
                True,
                f"pi-ai strips thoughtSignature across model boundary ({origin.get('provider')}/{origin.get('modelId')} -> {target_provider}/{target_model_id})",
            )
    return False, "all prior toolCall blocks share target model with thoughtSignature"


def replay_record_v03(rec: dict[str, Any], policy: dict[str, Any]) -> dict[str, Any]:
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
        chosen = pick_minimum_tier(models, floors["defaultMinimumTier"]) or models[0]
        rule = "allowed-model-fallback"
    elif chosen["tier"] < min_tier:
        chosen = pick_minimum_tier(models, min_tier) or models[0]
        rule = "sensitive-path-floor" if sensitive else "failure-step-up-floor"

    if features.get("cumulativeCostUsd", 0.0) >= policy["costCeilingUsdPerTask"] and not sensitive:
        chosen = pick_minimum_tier(models, max(floors["defaultMinimumTier"], policy["stepDown"]["neverBelowTier"])) or models[0]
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

    floor_violation = chosen["tier"] < min_tier and rule != "cost-ceiling-cap"
    return {
        "decisionId": rec.get("decisionId"),
        "original": rec.get("selected"),
        "replayed": {"provider": chosen["provider"], "modelId": chosen["modelId"]},
        "originalRule": rec.get("policyRuleFired"),
        "replayedRule": rule,
        "changed": (rec.get("selected") or {}).get("modelId") != chosen["modelId"]
        or (rec.get("selected") or {}).get("provider") != chosen["provider"],
        "floorViolation": floor_violation,
        "compatibilityActivated": False,
        "coldCacheChanged": False,
        "estimatedCostDeltaUsd": 0.0,
    }


def replay_record_v04(
    rec: dict[str, Any],
    policy: dict[str, Any],
    session_tool_origins: list[dict[str, Any]],
) -> dict[str, Any]:
    features = (rec.get("engineInputs") or {}).get("features") or {}
    # Note: v0.3 traces recorded finalSuggestion in engineOutput; use raw suggestion fallback if present.
    suggestion = dict(rec.get("engineOutput") or {})
    models = policy["models"]
    by_key = {(m["provider"], m["modelId"]): m for m in models}
    floors = policy["floors"]
    level = str(rec.get("level") or "session")

    sensitive = bool(features.get("sensitive"))
    failing = (
        features.get("failingTests", 0) > 0
        or features.get("failedCommands", 0) >= 2
        or features.get("repeatedEditRegions", 0) >= 2
        or features.get("turnsWithoutProgress", 0) >= 3
    )
    sensitive_floor = floors["sensitiveMinimumTier"] if sensitive else 0
    failure_floor = floors["failedStepUpMinimumTier"] if failing else 0
    hard_base_floor = max(floors["defaultMinimumTier"], policy["stepDown"]["neverBelowTier"], sensitive_floor)
    mandatory_min_tier = max(hard_base_floor, failure_floor)
    cost_ceiling_triggered = features.get("cumulativeCostUsd", 0.0) >= policy["costCeilingUsdPerTask"] and not sensitive
    effective_min_tier = hard_base_floor if cost_ceiling_triggered else mandatory_min_tier

    origins = list(features.get("toolCallHistoryModels") or session_tool_origins)

    chosen = by_key.get((suggestion.get("provider"), suggestion.get("modelId")))
    rule = "engine-suggestion-allowed"
    is_fallback = False
    if not chosen:
        is_fallback = True
        chosen = pick_minimum_tier(models, mandatory_min_tier)
        if not chosen:
            return {
                "decisionId": rec.get("decisionId"),
                "original": rec.get("selected"),
                "replayed": None,
                "originalRule": rec.get("policyRuleFired"),
                "replayedRule": "policy-no-eligible-model",
                "changed": True,
                "blocked": True,
                "fallback": True,
                "floorViolation": False,
                "compatibilityActivated": False,
                "coldCacheChanged": False,
                "estimatedCostDeltaUsd": 0.0,
            }
        elevated = mandatory_min_tier > floors["defaultMinimumTier"]
        rule = (
            f"allowed-model-fallback+{'sensitive-path-floor' if sensitive_floor >= failure_floor else 'failure-step-up-floor'}"
            if elevated
            else "allowed-model-fallback"
        )
    elif chosen["tier"] < mandatory_min_tier:
        is_fallback = True
        chosen = pick_minimum_tier(models, mandatory_min_tier, preferred_provider=chosen.get("provider"))
        if not chosen:
            return {
                "decisionId": rec.get("decisionId"),
                "original": rec.get("selected"),
                "replayed": None,
                "originalRule": rec.get("policyRuleFired"),
                "replayedRule": "policy-no-eligible-model",
                "changed": True,
                "blocked": True,
                "fallback": True,
                "floorViolation": False,
                "compatibilityActivated": False,
                "coldCacheChanged": False,
                "estimatedCostDeltaUsd": 0.0,
            }
        rule = "sensitive-path-floor" if sensitive_floor >= failure_floor else "failure-step-up-floor"

    if cost_ceiling_triggered:
        ceiling_model = pick_minimum_tier(models, hard_base_floor)
        if not ceiling_model:
            return {
                "decisionId": rec.get("decisionId"),
                "original": rec.get("selected"),
                "replayed": None,
                "originalRule": rec.get("policyRuleFired"),
                "replayedRule": "policy-no-eligible-model",
                "changed": True,
                "blocked": True,
                "fallback": False,
                "floorViolation": False,
                "compatibilityActivated": False,
                "coldCacheChanged": False,
                "estimatedCostDeltaUsd": 0.0,
            }
        if chosen["tier"] > ceiling_model["tier"]:
            chosen = ceiling_model
            rule = "cost-ceiling-cap"

    prev = rec.get("previous")
    prev_model = by_key.get((prev.get("provider"), prev.get("modelId"))) if prev else None
    prev_meets_floor = bool(prev_model and prev_model["tier"] >= effective_min_tier)

    if level == "session" and prev and prev_meets_floor:
        if rec.get("requestReason") == "retry" and policy.get("noSwitchRetry", True):
            chosen = prev_model
            rule = "no-switch-retry"
        elif (
            not cost_ceiling_triggered
            and chosen["tier"] < prev_model["tier"]
            and features.get("consecutiveProgressTurns", 0) < policy["stepDown"]["requireConsecutiveProgressTurns"]
        ):
            chosen = prev_model
            rule = "step-down-progress-gate"

    compat_bad, _ = has_incompatible_google_tool_history(level, origins, chosen["provider"], chosen["modelId"])
    compat_activated = False
    if compat_bad:
        compat_activated = True
        compat_fn = lambda m: not has_incompatible_google_tool_history(level, origins, m["provider"], m["modelId"])[0]
        if prev_model and prev_model["tier"] >= effective_min_tier and compat_fn(prev_model):
            chosen = prev_model
        else:
            chosen = (
                pick_minimum_tier(models, max(effective_min_tier, chosen["tier"]), compat_fn=compat_fn)
                or pick_minimum_tier(models, effective_min_tier, compat_fn=compat_fn)
            )
            if not chosen:
                return {
                    "decisionId": rec.get("decisionId"),
                    "original": rec.get("selected"),
                    "replayed": None,
                    "originalRule": rec.get("policyRuleFired"),
                    "replayedRule": "policy-no-eligible-model",
                    "changed": True,
                    "blocked": True,
                    "fallback": is_fallback,
                    "floorViolation": False,
                    "compatibilityActivated": True,
                    "coldCacheChanged": False,
                    "estimatedCostDeltaUsd": 0.0,
                }
        rule = f"{rule}+compatibility-guard"

    cs = rec.get("cacheState") or {}
    warm = bool(cs.get("warm"))
    prefix_tokens = int(
        rec.get("prefixTokens")
        or features.get("lastPromptTokens")
        or features.get("prefixTokensEstimate")
        or 256
    )
    econ_cfg = policy.get("switchEconomics") or {}
    overhead = float(econ_cfg.get("switchingOverheadUsd", 0.0))
    stay_model = prev_model or max(models, key=lambda m: (m.get("tier", 1), m.get("inputUsdPerMillion", 0.0)))
    stay_est = estimate_call_cost(stay_model, prefix_tokens, warm and level == "session", 0.0)
    same_model = bool(level == "session" and prev and prev.get("provider") == chosen["provider"] and prev.get("modelId") == chosen["modelId"])
    switch_est = stay_est if same_model else estimate_call_cost(chosen, prefix_tokens, False, overhead if level == "session" else 0.0)

    cold_cache_changed = False
    if level == "session" and prev and not same_model:
        savings_usd = stay_est - switch_est
        savings_ratio = (savings_usd / stay_est) if stay_est > 0 else 0.0
        min_usd = float(econ_cfg.get("warmMinimumSavingsUsd" if warm else "coldMinimumSavingsUsd", policy.get("minimumSavingsUsdToSwitch", 0.01) if warm else 0.0))
        min_ratio = float(econ_cfg.get("warmMinimumSavingsRatio" if warm else "coldMinimumSavingsRatio", policy.get("minimumSavingsRatioToSwitch", 0.08) if warm else 0.02))
        econ_ok = savings_usd >= min_usd and savings_ratio >= min_ratio
        can_stay_prev = bool(
            prev_model
            and prev_model["tier"] >= effective_min_tier
            and not has_incompatible_google_tool_history(level, origins, prev_model["provider"], prev_model["modelId"])[0]
        )
        stepping_up = chosen["tier"] > (prev_model["tier"] if prev_model else 0)
        if not econ_ok:
            if not stepping_up and not sensitive and not cost_ceiling_triggered and can_stay_prev:
                chosen = prev_model
                rule = "cache-aware-no-switch" if warm else "cold-cache-stay"
                switch_est = stay_est
                if not warm:
                    cold_cache_changed = True
            elif stepping_up:
                rule = f"{rule}+{'step-up-despite-switch-cost' if warm else 'cold-cache-escalation'}"
        elif not warm:
            rule = f"{rule}+cold-cache-switch-allowed"

    assert chosen["tier"] >= effective_min_tier, f"Floor invariant violated for {rec.get('decisionId')}"
    orig_sel = rec.get("selected") or {}
    orig_model = by_key.get((orig_sel.get("provider"), orig_sel.get("modelId")))
    orig_est = estimate_call_cost(orig_model, prefix_tokens, bool(level == "session" and orig_sel == prev and warm), 0.0) if orig_model else stay_est
    changed = orig_sel.get("modelId") != chosen["modelId"] or orig_sel.get("provider") != chosen["provider"]
    if not warm and changed:
        cold_cache_changed = True

    return {
        "decisionId": rec.get("decisionId"),
        "original": orig_sel,
        "replayed": {"provider": chosen["provider"], "modelId": chosen["modelId"]},
        "originalRule": rec.get("policyRuleFired"),
        "replayedRule": rule,
        "changed": changed,
        "blocked": False,
        "fallback": is_fallback,
        "floorViolation": False,
        "compatibilityActivated": compat_activated,
        "coldCacheChanged": cold_cache_changed,
        "estimatedCostDeltaUsd": switch_est - orig_est if changed else 0.0,
    }


def run_replay(rows: list[dict[str, Any]], policy: dict[str, Any], mode: str = "auto") -> dict[str, Any]:
    use_v04 = mode == "v04" or (mode == "auto" and str(policy.get("version", "")).startswith("0.4"))
    replayed: list[dict[str, Any]] = []
    origins_by_session: dict[str, list[dict[str, Any]]] = {}

    for rec in rows:
        sid = str(rec.get("sessionId") or "_default")
        origins = origins_by_session.setdefault(sid, [])
        res = replay_record_v04(rec, policy, origins) if use_v04 else replay_record_v03(rec, policy)
        replayed.append(res)
        if rec.get("taskOutcome") == "toolUse":
            sel = rec.get("selected") or {}
            entry = {
                "provider": sel.get("provider", ""),
                "modelId": sel.get("modelId", ""),
                "hasThoughtSignature": sel.get("provider") == "google",
            }
            if entry not in origins:
                origins.append(entry)

    blocked = [r for r in replayed if r.get("blocked")]
    successful = [r for r in replayed if not r.get("blocked")]
    changed_successful = [r for r in successful if r["changed"]]
    changed_all = [r for r in replayed if r["changed"]]
    floor_violations = sum(1 for r in successful if r["floorViolation"])
    fallback_decisions = sum(1 for r in replayed if r.get("fallback") or r["replayedRule"] == "allowed-model-fallback")
    compat_activations = sum(1 for r in replayed if r["compatibilityActivated"])
    cold_cache_changes = sum(1 for r in successful if r["coldCacheChanged"])
    est_delta_usd = sum(float(r["estimatedCostDeltaUsd"]) for r in successful)
    return {
        "mode": "v04" if use_v04 else "v03",
        "total": len(replayed),
        "successfulDecisions": len(successful),
        "blockedDecisions": len(blocked),
        "fallbackDecisions": fallback_decisions,
        "changed": len(changed_successful),
        "changedIncludingBlocked": len(changed_all),
        "floorViolations": floor_violations,
        "compatibilityActivations": compat_activations,
        "coldCacheChanges": cold_cache_changes,
        "estimatedCostDeltaUsd": round(est_delta_usd, 6),
        "diffs": changed_all[:25],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Replay a candidate policy over decision traces.")
    parser.add_argument("--traces", type=Path, default=Path("traces/decisions.jsonl"))
    parser.add_argument("--policy", type=Path, default=Path("policy/router-policy.json"))
    parser.add_argument("--mode", choices=["auto", "v03", "v04"], default="auto")
    args = parser.parse_args()

    policy = json.loads(args.policy.read_text())
    rows = [json.loads(line) for line in args.traces.read_text().splitlines() if line.strip()]
    summary = run_replay(rows, policy, mode=args.mode)
    if summary["mode"] == "v03":
        compact = {"total": summary["total"], "changed": summary["changed"], "diffs": summary["diffs"][:10]}
        print(json.dumps(compact, indent=2))
    else:
        print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
