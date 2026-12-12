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


test("evaluate_runs.py enforces HELDOUT.md strict filtering and catches cross-config contamination", () => {
  const okOut = execFileSync("python3", ["scripts/evaluate_runs.py", "--heldout", "HELDOUT.md"], { encoding: "utf8" });
  const parsedOk = JSON.parse(okOut);
  assert.equal(parsedOk.validation.ok, true);
  assert.deepEqual(parsedOk.validation.errors, []);

  const tmp = mkdtempSync(join(tmpdir(), "val-eval-"));
  try {
    const runsCopy = join(tmp, "runs");
    mkdirSync(runsCopy, { recursive: true });
    cpSync("runs/A", join(runsCopy, "A"), { recursive: true });
    cpSync("runs/B", join(runsCopy, "B"), { recursive: true });
    cpSync("runs/Best", join(runsCopy, "Best"), { recursive: true });
    // Copy Best trial inside pinned baseline A to simulate cross-configuration contamination.
    cpSync(
      join(runsCopy, "Best", "2026-12-12__11-02-35", "copier-org__copier-2646__eGAYyML"),
      join(runsCopy, "A", "contaminated"),
      { recursive: true },
    );

    const bad = spawnSync(
      "python3",
      ["scripts/evaluate_runs.py", "--runs-dir", runsCopy, "--heldout", "HELDOUT.md"],
      { encoding: "utf8" },
    );
    assert.notEqual(bad.status, 0);
    assert.match(bad.stdout, /cross-config contamination|duplicate task evaluations/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("validate_claims.py passes cleanly on repo and catches tampered Brier or confidence values", () => {
  const okOut = execFileSync("python3", ["scripts/validate_claims.py", "--json"], { encoding: "utf8" });
  const parsed = JSON.parse(okOut);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.claimsChecked, 12);
  assert.equal(parsed.brier.historical.recalculatedBrier, 0.2742);
  assert.equal(parsed.brier.prospective.recalculatedBrier, 0.0366);

  const tmp = mkdtempSync(join(tmpdir(), "val-claims-"));
  try {
    for (const f of ["CLAIMS.md", "PREDICTIONS.md", "PREDICTIONS_V040.md", "FAILURES.md", "RESULTS_V040.md", "RESULTS.md", "KNOWN_GAPS.md"]) {
      cpSync(f, join(tmp, f));
    }
    cpSync("src", join(tmp, "src"), { recursive: true });
    cpSync("tests", join(tmp, "tests"), { recursive: true });
    cpSync("scripts", join(tmp, "scripts"), { recursive: true });
    cpSync("policy", join(tmp, "policy"), { recursive: true });
    cpSync("evaluations", join(tmp, "evaluations"), { recursive: true });
    writeFileSync(
      join(tmp, "CLAIMS.md"),
      readFileSync(join(tmp, "CLAIMS.md"), "utf8").replace("| **0.98** |", "| **1.25** |"),
    );
    const bad = spawnSync("python3", ["scripts/validate_claims.py", "--root", tmp, "--json"], { encoding: "utf8" });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stdout, /out of \[0,1\] bounds/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
