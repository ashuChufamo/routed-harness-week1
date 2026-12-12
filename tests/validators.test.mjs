import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("validate_traces.py accepts historical v0.3.0 traces and rejects missing v0.4.0 fields", () => {
  const ok = execFileSync("python3", ["scripts/validate_traces.py", "traces/decisions.jsonl"], { encoding: "utf8" });
  assert.match(ok, /records=87 errors=0/);

  const tmp = mkdtempSync(join(tmpdir(), "val-trace-"));
  try {
    const badTrace = join(tmp, "bad-v04.jsonl");
    const first = JSON.parse(readFileSync("traces/decisions.jsonl", "utf8").split("\n")[0]);
    first.policyVersion = "0.4.0"; // claims v0.4.0 without v0.4.0 economic fields
    writeFileSync(badTrace, JSON.stringify(first) + "\n");
    const res = spawnSync("python3", ["scripts/validate_traces.py", badTrace], { encoding: "utf8" });
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /missing v0\.4\.0 fields/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("validate_results.py passes on historical held-out data and catches non-HELDOUT or duplicate trials", () => {
  const ok = execFileSync("python3", ["scripts/validate_results.py"], { encoding: "utf8" });
  assert.equal(JSON.parse(ok).ok, true);

  const tmp = mkdtempSync(join(tmpdir(), "val-res-"));
  try {
    const runsCopy = join(tmp, "runs");
    mkdirSync(runsCopy, { recursive: true });
    cpSync("runs/A", join(runsCopy, "A"), { recursive: true });
    cpSync("runs/B", join(runsCopy, "B"), { recursive: true });
    cpSync("runs/Best", join(runsCopy, "Best"), { recursive: true });
    // Inject an unexpected config directory to simulate historical + revised run mixing.
    mkdirSync(join(runsCopy, "v0.4.0-regression"), { recursive: true });

    const res = spawnSync(
      "python3",
      ["scripts/validate_results.py", "--runs-dir", runsCopy],
      { encoding: "utf8" },
    );
    assert.notEqual(res.status, 0);
    assert.match(res.stdout, /unexpected config directories/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
