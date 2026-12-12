#!/usr/bin/env python3
"""Compute Harbor + decision-trace metrics for A, B, and Best configurations."""
import argparse
import json
import math
import statistics
from datetime import datetime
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


def load_policy_models(policy_path: Path) -> dict[tuple[str, str], dict[str, Any]]:
    if not policy_path.exists():
        return {}
    policy = json.loads(policy_path.read_text())
    return {(m["provider"], m["modelId"]): m for m in policy.get("models", [])}


def parse_duration_sec(data: dict[str, Any]) -> float | None:
    if isinstance(data.get("duration_sec"), (int, float)):
        return float(data["duration_sec"])
    start = data.get("started_at")
    end = data.get("finished_at")
    if isinstance(start, str) and isinstance(end, str):
        try:
            t0 = datetime.fromisoformat(start.replace("Z", "+00:00"))
            t1 = datetime.fromisoformat(end.replace("Z", "+00:00"))
            return max(0.0, (t1 - t0).total_seconds())
        except ValueError:
            return None
    return None


def find_trial_result_files(run_dir: Path) -> list[Path]:
    if not run_dir.exists():
        return []
    results = []
    for p in sorted(run_dir.rglob("result.json")):
        data = load_json(p)
        if data and isinstance(data.get("task_name"), str):
            results.append(p)
    return results


def split_cost_usd(
    model_info: dict[str, Any] | None,
    *,
    uncached_input: int,
    cache_read: int,
    cache_write: int,
    output: int,
) -> dict[str, float]:
    if not model_info:
        return {"cached": 0.0, "uncached": 0.0, "output": 0.0}
    cached = (cache_read / 1_000_000) * float(model_info.get("cacheReadUsdPerMillion", 0.0))
    uncached = (uncached_input / 1_000_000) * float(model_info.get("inputUsdPerMillion", 0.0)) + (
        cache_write / 1_000_000
    ) * float(model_info.get("cacheWriteUsdPerMillion", 0.0))
    out = (output / 1_000_000) * float(model_info.get("outputUsdPerMillion", 0.0))
    return {"cached": cached, "uncached": uncached, "output": out}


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


def min_detectable_drop(n: int, p_baseline: float = 0.5) -> float:
    if n <= 0:
        return 1.0
    z_alpha = 1.96
    z_beta = 0.8416
    se = math.sqrt(max(1e-9, 2 * p_baseline * (1 - p_baseline) / n))
    return min(1.0, (z_alpha + z_beta) * se)


def collect_run_traces(run_dir: Path, fallback_traces: list[dict[str, Any]]) -> list[dict[str, Any]]:
    discovered: list[dict[str, Any]] = []
    if run_dir.exists():
        for p in sorted(run_dir.rglob("routed-harness/decisions.jsonl")):
            discovered.extend(load_jsonl(p))
    return discovered if discovered else fallback_traces


def extract_pi_call_latencies(trial_dir: Path) -> list[float]:
    pi_txt = trial_dir / "agent" / "pi.txt"
    if not pi_txt.exists():
        return []
    latencies: list[float] = []
    for line in pi_txt.read_text().splitlines():
        if not line.strip():
            continue
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if ev.get("type") == "message_end":
            msg = ev.get("message") or {}
            if msg.get("role") == "assistant" and isinstance(msg.get("durationMs"), (int, float)):
                latencies.append(float(msg["durationMs"]))
    return latencies


def summarize_config(
    run_dir: Path,
    traces: list[dict[str, Any]],
    policy_models: dict[tuple[str, str], dict[str, Any]],
    pinned_model_key: tuple[str, str] | None = None,
) -> dict[str, Any]:
    task_files = find_trial_result_files(run_dir)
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
        task_id = str(data.get("task_name") or rf.parent.name).split("/")[-1]
        verifier = data.get("verifier_result") or {}
        rewards = verifier.get("rewards") or {}
        ok = 1 if (rewards.get("reward", 0) or 0) > 0 or data.get("passed") else 0
        passed += ok
        outcomes_by_task[task_id] = ok
        dur = parse_duration_sec(data)
        if dur is not None:
            wall_times.append(dur)

        if not traces:
            call_latencies.extend(extract_pi_call_latencies(rf.parent))

        usage = data.get("agent_result") or data
        total_cost += float(usage.get("cost_usd", 0.0) or 0.0)
        n_in = int(usage.get("n_input_tokens", 0) or 0)
        n_cr = int(usage.get("n_cache_tokens", 0) or 0)
        n_out = int(usage.get("n_output_tokens", 0) or 0)
        uncached = max(0, n_in - n_cr)
        input_tokens += uncached
        cache_read_tokens += n_cr
        output_tokens += n_out
        if pinned_model_key:
            split = split_cost_usd(
                policy_models.get(pinned_model_key),
                uncached_input=uncached,
                cache_read=n_cr,
                cache_write=0,
                output=n_out,
            )
            cached_cost += split["cached"]
            input_cost += split["uncached"]
            output_cost += split["output"]

    if traces:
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
                u_in = int(au.get("input", 0) or 0)
                u_cr = int(au.get("cacheRead", 0) or 0)
                u_cw = int(au.get("cacheWrite", 0) or 0)
                u_out = int(au.get("output", 0) or 0)
                t_in += u_in
                t_cr += u_cr
                t_cw += u_cw
                t_out += u_out
                t_total_cost += float(au.get("cost", 0.0) or 0.0)
                m_key = (
                    str(au.get("provider") or sel.get("provider") or ""),
                    str(au.get("modelId") or sel.get("modelId") or ""),
                )
                split = split_cost_usd(
                    policy_models.get(m_key),
                    uncached_input=u_in,
                    cache_read=u_cr,
                    cache_write=u_cw,
                    output=u_out,
                )
                t_cached_cost += split["cached"]
                t_input_cost += split["uncached"]
                t_output_cost += split["output"]
                if isinstance(au.get("durationMs"), (int, float)):
                    call_latencies.append(float(au["durationMs"]))
        if t_in + t_cr + t_cw + t_out > 0:
            input_tokens = t_in
            cache_read_tokens = t_cr
            cache_write_tokens = t_cw
            output_tokens = t_out
            cached_cost = t_cached_cost
            input_cost = t_input_cost
            output_cost = t_output_cost
            if t_total_cost > 0:
                total_cost = t_total_cost

    if total_cost == 0.0 and (cached_cost + input_cost + output_cost) > 0:
        total_cost = cached_cost + input_cost + output_cost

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


def render_markdown(summary: dict[str, Any], heldout_ids: list[str]) -> str:
    lines = [
        "# Results",
        "",
        f"Held-out tasks evaluated: {len(heldout_ids)}",
        "",
        "| Config | Passed | Pass Rate (95% CI) | Total Cost USD | Cost / Passed Task | Cached Input USD | Uncached Input USD | Output USD | Cache Hit Rate | Median Call Latency (ms) | Median Wall Time (s) | Switches |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for cfg in ("A", "B", "Best"):
        s = summary[cfg]
        ci = s["pass_rate_ci95"]
        cpp = f"${s['cost_per_passed_usd']:.4f}" if s["cost_per_passed_usd"] is not None else "n/a"
        lat = f"{s['median_call_latency_ms']:.0f}" if s["median_call_latency_ms"] is not None else "n/a"
        wall = f"{s['median_wall_sec']:.1f}" if s["median_wall_sec"] is not None else "n/a"
        split = s["cost_split_usd"]
        lines.append(
            f"| {cfg} | {s['tasks_passed']}/{s['tasks_total']} | "
            f"{s['pass_rate']*100:.1f}% ({ci[0]*100:.1f}%–{ci[1]*100:.1f}%) | "
            f"${s['total_cost_usd']:.4f} | {cpp} | ${split['cached']:.4f} | ${split['uncached']:.4f} | ${split['output']:.4f} | "
            f"{s['cache_hit_rate']*100:.1f}% | {lat} | {wall} | {s['switches']} |"
        )
    lines.extend(["", "## Per-Task Outcomes", "", "| Task ID | A | B | Best |", "|---|---|---|---|"])
    for tid in heldout_ids:
        a_res = "PASS" if summary["A"]["outcomes_by_task"].get(tid) else ("FAIL" if tid in summary["A"]["outcomes_by_task"] else "MISSING")
        b_res = "PASS" if summary["B"]["outcomes_by_task"].get(tid) else ("FAIL" if tid in summary["B"]["outcomes_by_task"] else "MISSING")
        best_res = "PASS" if summary["Best"]["outcomes_by_task"].get(tid) else ("FAIL" if tid in summary["Best"]["outcomes_by_task"] else "MISSING")
        lines.append(f"| `{tid}` | {a_res} | {b_res} | {best_res} |")

    if "paired_Best_vs_A" in summary:
        p = summary["paired_Best_vs_A"]
        diff, lo, hi = p["diff_ci95"]
        lines.extend(
            [
                "",
                f"- Paired pass-rate delta (`Best - A`, n={p['n']}): {diff*100:+.1f}% (95% CI {lo*100:+.1f}% to {hi*100:+.1f}%)",
                f"- Minimum detectable drop at 80% power (alpha=0.05): {p['min_detectable_drop_80pct_power']*100:.1f}%",
            ]
        )
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate Harbor runs and decision traces.")
    parser.add_argument("--runs-dir", type=Path, default=Path("runs"))
    parser.add_argument("--traces", type=Path, default=Path("traces/decisions.jsonl"))
    parser.add_argument("--policy", type=Path, default=Path("policy/router-policy.json"))
    parser.add_argument("--heldout", type=Path, default=None)
    parser.add_argument("--write-results", type=Path, default=None)
    parser.add_argument("--write-json", type=Path, default=None)
    args = parser.parse_args()

    policy_models = load_policy_models(args.policy)
    fallback_traces = load_jsonl(args.traces)
    best_traces = collect_run_traces(args.runs_dir / "Best", fallback_traces)

    policy_raw = load_json(args.policy) or {}
    models_sorted = sorted(policy_raw.get("models", []), key=lambda m: (m.get("tier", 1), m.get("inputUsdPerMillion", 0.0)))
    cheapest_key = (models_sorted[0]["provider"], models_sorted[0]["modelId"]) if models_sorted else None
    strongest_key = (models_sorted[-1]["provider"], models_sorted[-1]["modelId"]) if models_sorted else None

    summary: dict[str, Any] = {
        "A": summarize_config(args.runs_dir / "A", [], policy_models, strongest_key),
        "B": summarize_config(args.runs_dir / "B", [], policy_models, cheapest_key),
        "Best": summarize_config(args.runs_dir / "Best", best_traces, policy_models),
    }

    common_tasks = sorted(set(summary["A"]["outcomes_by_task"]) & set(summary["Best"]["outcomes_by_task"]))
    if common_tasks:
        a_vec = [summary["A"]["outcomes_by_task"][t] for t in common_tasks]
        best_vec = [summary["Best"]["outcomes_by_task"][t] for t in common_tasks]
        summary["paired_Best_vs_A"] = {
            "n": len(common_tasks),
            "diff_ci95": paired_mcnemar_ci(a_vec, best_vec),
            "min_detectable_drop_80pct_power": min_detectable_drop(len(common_tasks), summary["A"]["pass_rate"]),
        }

    if args.write_results:
        heldout_ids = (
            [ln.strip() for ln in args.heldout.read_text().splitlines() if ln.strip() and not ln.startswith("#")]
            if args.heldout and args.heldout.exists()
            else common_tasks
        )
        args.write_results.write_text(render_markdown(summary, heldout_ids))

    if args.write_json:
        args.write_json.write_text(json.dumps(summary, indent=2) + "\n")

    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
