#!/usr/bin/env bash
set -euo pipefail

HELDOUT_FILE="${1:-HELDOUT.md}"
ENGINE="${ROUTED_HARNESS_ENGINE:-rules}"
MAX_TURNS="${HARBOR_MAX_TURNS:-30}"
CONCURRENCY="${HARBOR_CONCURRENCY:-1}"

if [[ -f ".env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ ! -f "$HELDOUT_FILE" ]]; then
  echo "Missing $HELDOUT_FILE. Commit the shared held-out SWE-rebench task list first." >&2
  exit 1
fi

mapfile -t TASK_IDS < <(grep -Ev '^\s*(#|$)' "$HELDOUT_FILE")
if [[ "${#TASK_IDS[@]}" -eq 0 ]]; then
  echo "$HELDOUT_FILE contains no task IDs." >&2
  exit 1
fi

INCLUDE_ARGS=()
for tid in "${TASK_IDS[@]}"; do
  INCLUDE_ARGS+=(-i "$tid")
done

export PYTHONPATH="${PYTHONPATH:-.}"

echo "Running Config A (pinned strongest: google/gemini-3.5-flash)..."
harbor run -d swe-rebench/swe-rebench-leaderboard "${INCLUDE_ARGS[@]}" -n "$CONCURRENCY" -a pi --ak version=1.8.0 --ak "max_turns=$MAX_TURNS" -m google/gemini-3.5-flash -o runs/A

echo "Running Config B (pinned cheapest paid: google/gemini-3.1-flash-lite)..."
harbor run -d swe-rebench/swe-rebench-leaderboard "${INCLUDE_ARGS[@]}" -n "$CONCURRENCY" -a pi --ak version=1.8.0 --ak "max_turns=$MAX_TURNS" -m google/gemini-3.1-flash-lite -o runs/B

echo "Running Config Best (adapters.routed_pi:RoutedPi, engine=$ENGINE)..."
harbor run -d swe-rebench/swe-rebench-leaderboard "${INCLUDE_ARGS[@]}" -n "$CONCURRENCY" -a adapters.routed_pi:RoutedPi --ak "engine=$ENGINE" --ak "max_turns=$MAX_TURNS" -m google/gemini-3.5-flash -o runs/Best

mkdir -p traces
: > traces/decisions.jsonl
while IFS= read -r -d '' f; do
  cat "$f" >> traces/decisions.jsonl
done < <(find runs/Best -name decisions.jsonl -path '*/routed-harness/*' -print0 | sort -z)

python3 scripts/validate_traces.py traces/decisions.jsonl
python3 scripts/evaluate_runs.py --runs-dir runs --traces traces/decisions.jsonl --policy policy/router-policy.json --heldout "$HELDOUT_FILE" --write-results RESULTS.md
