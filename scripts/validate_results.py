#!/usr/bin/env python3
"""Validate held-out Harbor runs, RESULTS.md, and traces/decisions.jsonl integrity."""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from evaluate_runs import find_trial_result_files, load_json, load_jsonl, summarize_config, load_policy_models


def load_heldout(path: Path) -> list[str]:
    return [ln.strip() for ln in path.read_text().splitlines() if ln.strip() and not ln.startswith("#")]


def parse_results_table_tasks(md_text: str) -> list[str]:
    tasks: list[str] = []
    in_per_task = False
    for line in md_text.splitlines():
        if line.startswith("## Per-Task Outcomes"):
            in_per_task = True
            continue
        if in_per_task and line.startswith("## "):
            break
        if in_per_task and line.startswith("| `"):
            m = re.match(r"^\|\s*`([^`]+)`\s*\|", line)
            if m:
                tasks.append(m.group(1))
    return tasks


def validate(
    runs_dir: Path,
    heldout_path: Path,
    results_md: Path,
    traces_path: Path,
    policy_path: Path,
    expected_policy_prefix: str | None = None,
) -> list[str]:
    errors: list[str] = []
    heldout = load_heldout(heldout_path)
    heldout_set = set(heldout)

    if runs_dir.exists():
        extra_cfgs = sorted(p.name for p in runs_dir.iterdir() if p.is_dir() and p.name not in ("A", "B", "Best"))
        if extra_cfgs:
            errors.append(f"{runs_dir}: unexpected config directories mixed with held-out runs: {extra_cfgs}")

    for cfg in ("A", "B", "Best"):
        cfg_dir = runs_dir / cfg
        if not cfg_dir.exists():
            errors.append(f"missing runs/{cfg} directory")
            continue
        files = find_trial_result_files(cfg_dir)
        seen_tasks: list[str] = []
        for rf in files:
            data = load_json(rf) or {}
            tid = str(data.get("task_name") or rf.parent.name).split("/")[-1]
            if tid not in heldout_set:
                errors.append(f"runs/{cfg}: unknown task ID not in {heldout_path.name}: {tid}")
            seen_tasks.append(tid)
            rewards = (data.get("verifier_result") or {}).get("rewards") or {}
            if "reward" in rewards and rewards["reward"] not in (0, 1, 0.0, 1.0):
                errors.append(f"runs/{cfg}/{tid}: invalid reward value {rewards['reward']}")
        if len(seen_tasks) != len(set(seen_tasks)):
            errors.append(f"runs/{cfg}: duplicate task trials found: {seen_tasks}")
        missing = sorted(heldout_set - set(seen_tasks))
        if missing:
            errors.append(f"runs/{cfg}: missing held-out task IDs: {missing}")

    if results_md.exists():
        md_text = results_md.read_text()
        md_tasks = parse_results_table_tasks(md_text)
        unknown_md = sorted(set(md_tasks) - heldout_set)
        missing_md = sorted(heldout_set - set(md_tasks))
        if unknown_md:
            errors.append(f"{results_md.name}: unknown task IDs in table: {unknown_md}")
        if missing_md:
            errors.append(f"{results_md.name}: missing held-out task IDs in table: {missing_md}")
        if len(md_tasks) != len(set(md_tasks)):
            errors.append(f"{results_md.name}: duplicate task rows in table")

    traces = load_jsonl(traces_path)
    if expected_policy_prefix:
        mixed = [r.get("policyVersion") for r in traces if not str(r.get("policyVersion", "")).startswith(expected_policy_prefix)]
        if mixed:
            errors.append(f"{traces_path}: mixed policyVersion values {set(mixed)}, expected {expected_policy_prefix}*")

    policy_models = load_policy_models(policy_path)
    policy_raw = load_json(policy_path) or {}
    models_sorted = sorted(policy_raw.get("models", []), key=lambda m: (m.get("tier", 1), m.get("inputUsdPerMillion", 0.0)))
    cheapest_key = (models_sorted[0]["provider"], models_sorted[0]["modelId"]) if models_sorted else None
    strongest_key = (models_sorted[-1]["provider"], models_sorted[-1]["modelId"]) if models_sorted else None

    for cfg, tr, pk in (
        ("A", [], strongest_key),
        ("B", [], cheapest_key),
        ("Best", traces, None),
    ):
        if (runs_dir / cfg).exists():
            s = summarize_config(runs_dir / cfg, tr, policy_models, pk)
            split = s["cost_split_usd"]
            recomputed = split["cached"] + split["uncached"] + split["output"]
            if abs(recomputed - s["total_cost_usd"]) > 1e-4:
                errors.append(
                    f"{cfg}: cost split mismatch ({recomputed:.6f} vs total {s['total_cost_usd']:.6f})"
                )
            if results_md.exists():
                md_text = results_md.read_text()
                expected_pass = f"| {cfg} | {s['tasks_passed']}/{s['tasks_total']} |"
                if expected_pass not in md_text:
                    errors.append(f"{results_md.name}: missing or mismatched summary row for {cfg} (expected '{expected_pass}')")
                expected_cost = f"${s['total_cost_usd']:.4f}"
                if expected_cost not in md_text:
                    errors.append(f"{results_md.name}: missing expected total cost {expected_cost} for {cfg}")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate held-out runs, RESULTS.md, and traces integrity.")
    parser.add_argument("--runs-dir", type=Path, default=Path("runs"))
    parser.add_argument("--heldout", type=Path, default=Path("HELDOUT.md"))
    parser.add_argument("--results-md", type=Path, default=Path("RESULTS.md"))
    parser.add_argument("--traces", type=Path, default=Path("traces/decisions.jsonl"))
    parser.add_argument("--policy", type=Path, default=Path("policy/router-policy.json"))
    parser.add_argument("--expected-policy-prefix", type=str, default="0.3")
    args = parser.parse_args()

    errors = validate(
        runs_dir=args.runs_dir,
        heldout_path=args.heldout,
        results_md=args.results_md,
        traces_path=args.traces,
        policy_path=args.policy,
        expected_policy_prefix=args.expected_policy_prefix or None,
    )
    print(json.dumps({"ok": len(errors) == 0, "errors": errors}, indent=2))
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
