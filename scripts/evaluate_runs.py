#!/usr/bin/env python3
"""Compute Harbor + decision-trace metrics for A, B, and Best configurations."""
import argparse
import json
import math
import statistics
from pathlib import Path
from typing import Any


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def load_json(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    return json.loads(path.read_text())


def wilson_ci(successes: int, total: int, z: float = 1.96) -> tuple[float, float]:
    if total == 0:
        return (0.0, 0.0)
    p = successes / total
    denom = 1.0 + z * z / total
    center = (p + z * z / (2 * total)) / denom
    half = (z * math.sqrt((p * (1 - p) + z * z / (4 * total)) / total)) / denom
    return (max(0.0, center - half), min(1.0, center + half))


def paired_mcnemar_ci(a_pass: list[int], x_pass: list[int], z: float = 1.96) -> tuple[float, float, float]:
    n = len(a_pass)
    if n == 0:
        return (0.0, 0.0, 0.0)
    diffs = [x - a for a, x in zip(a_pass, x_pass)]
    mean = sum(diffs) / n
    if n < 2:
        return (mean, mean, mean)
    var = sum((d - mean) ** 2 for d in diffs) / (n - 1)
    se = math.sqrt(var / n)
    return (mean, mean - z * se, mean + z * se)


def min_detectable_drop(n: int, p_baseline: float = 0.5, alpha: float = 0.05, power: float = 0.80) -> float:
    if n <= 0:
        return 1.0
    # Approximate two-sided z-test minimum detectable difference in proportions
    z_alpha = 1.96
    z_beta = 0.8416
    se = math.sqrt(max(1e-9, 2 * p_baseline * (1 - p_baseline) / n))
    return min(1.0, (z_alpha + z_beta) * se)


def summarize_config(run_dir: Path, traces: list[dict[str, Any]]) -> dict[str, Any]:
    task_files = sorted(run_dir.glob("*/result.json"))
    passed = 0
    total = 0
    wall_times: list[float] = []
    call_latencies: list[float] = []
    input_cost = 0.0
    cached_cost = 0.0
    output_cost = 0.0
    total_cost = 0.0
    input_tokens = 0
    cache_read_tokens = 0
    cache_write_tokens = 0
    output_tokens = 0
    switches = 0
    outcomes_by_task: dict[str, int] = {}

    for rf in task_files:
        data = load_json(rf) or {}
        total += 1
        task_id = rf.parent.name
        verifier = data.get("verifier_result") or {}
        rewards = verifier.get("rewards") or {}
        ok = 1 if (rewards.get("reward", 0) or 0) > 0 or data.get("passed") else 0
        passed += ok
        outcomes_by_task[task_id] = ok
        if isinstance(data.get("duration_sec"), (int, float)):
            wall_times.append(float(data["duration_sec"]))
        elif data.get("started_at") and data.get("finished_at"):
            # ISO timestamp delta fallback handled externally if needed
            pass

        usage = data.get("agent_result") or data
        total_cost += float(usage.get("cost_usd", 0.0) or 0.0)
        input_tokens += int(usage.get("n_input_tokens", 0) or 0)
        cache_read_tokens += int(usage.get("n_cache_tokens", 0) or 0)
        output_tokens += int(usage.get("n_output_tokens", 0) or 0)

    if traces:
        # Prefer exact decision-trace breakdown when available (Best configuration)
        t_input_cost = 0.0
        t_cached_cost = 0.0
        t_output_cost = 0.0
        t_total_cost = 0.0
        t_in = t_cr = t_cw = t_out = 0
        for row in traces:
            prev = row.get("previous")
            sel = row.get("selected") or {}
            if row.get("level") == "session" and prev and (
                prev.get("provider") != sel.get("provider") or prev.get("modelId") != sel.get("modelId")
            ):
                switches += 1
            au = row.get("actualUsage") or {}
            if au:
                t_in += int(au.get("input", 0) or 0)
                t_cr += int(au.get("cacheRead", 0) or 0)
                t_cw += int(au.get("cacheWrite", 0) or 0)
                t_out += int(au.get("output", 0) or 0)
                t_total_cost += float(au.get("cost", 0.0) or 0.0)
                if isinstance(au.get("durationMs"), (int, float)):
                    call_latencies.append(float(au["durationMs"]))
        if t_in + t_cr + t_cw + t_out > 0:
            input_tokens = t_in
            cache_read_tokens = t_cr
            cache_write_tokens = t_cw
            output_tokens = t_out
            if t_total_cost > 0:
                total_cost = t_total_cost

    prompt_total = input_tokens + cache_read_tokens + cache_write_tokens
    cache_hit_rate = (cache_read_tokens / prompt_total) if prompt_total > 0 else 0.0
    cost_per_passed = (total_cost / passed) if passed > 0 else None
    median_latency = statistics.median(call_latencies) if call_latencies else None
    p90_latency = (
        sorted(call_latencies)[max(0, math.ceil(0.9 * len(call_latencies)) - 1)]
        if call_latencies
        else None
    )
    median_wall = statistics.median(wall_times) if wall_times else None

    return {
        "tasks_total": total,
        "tasks_passed": passed,
        "pass_rate": (passed / total) if total > 0 else 0.0,
        "pass_rate_ci95": wilson_ci(passed, total),
        "total_cost_usd": total_cost,
        "cost_per_passed_usd": cost_per_passed,
        "input_tokens": input_tokens,
        "cache_read_tokens": cache_read_tokens,
        "cache_write_tokens": cache_write_tokens,
        "output_tokens": output_tokens,
        "cache_hit_rate": cache_hit_rate,
        "median_call_latency_ms": median_latency,
        "p90_call_latency_ms": p90_latency,
        "median_wall_sec": median_wall,
        "switches": switches,
        "cost_split_usd": {
            "cached": cached_cost,
            "uncached": input_cost,
            "output": output_cost,
        },
        "outcomes_by_task": outcomes_by_task,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate Harbor runs and decision traces.")
    parser.add_argument("--runs-dir", type=Path, default=Path("runs"))
    parser.add_argument("--traces", type=Path, default=Path("traces/decisions.jsonl"))
    args = parser.parse_args()

    traces = load_jsonl(args.traces)
    summary = {}
    for cfg in ("A", "B", "Best"):
        cfg_dir = args.runs_dir / cfg
        summary[cfg] = summarize_config(cfg_dir, traces if cfg == "Best" else [])

    common_tasks = sorted(set(summary["A"]["outcomes_by_task"]) & set(summary["Best"]["outcomes_by_task"]))
    if common_tasks:
        a_vec = [summary["A"]["outcomes_by_task"][t] for t in common_tasks]
        best_vec = [summary["Best"]["outcomes_by_task"][t] for t in common_tasks]
        summary["paired_Best_vs_A"] = {
            "n": len(common_tasks),
            "diff_ci95": paired_mcnemar_ci(a_vec, best_vec),
            "min_detectable_drop_80pct_power": min_detectable_drop(len(common_tasks), summary["A"]["pass_rate"]),
        }

    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
