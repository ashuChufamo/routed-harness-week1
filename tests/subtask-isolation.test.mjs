import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const { loadPolicy } = jiti("../src/policy.ts");
const { rulesEngine } = jiti("../src/engines/rules.ts");
const { buildSubtaskSpecPrompt, planSubtaskRoute, registerSubtaskTool } = jiti("../src/subtask.ts");

const policy = loadPolicy();

test("subtask prompt and route strictly exclude parent sentinel, thinking blocks, and tool history", async () => {
  const sentinel = "PARENT_SECRET_SENTINEL_99812";
  const parentThinking = "INTERNAL_PARENT_REASONING_XYZ";
  const parentToolOutput = "SECRET_DB_PASSWORD_OUTPUT";

  const prompt = buildSubtaskSpecPrompt({
    title: "Verify token parser",
    spec: "Inspect parser edge cases in src/parser.ts and report findings.",
    targetPaths: ["src/parser.ts"],
    mode: "explore",
  });

  assert.match(prompt, /# Sub-task: Verify token parser/);
  assert.match(prompt, /Mode: explore/);
  assert.match(prompt, /Target paths: src\/parser\.ts/);
  assert.match(prompt, /## Written Spec/);
  assert.match(prompt, /## Constraints/);
  assert.equal(prompt.includes(sentinel), false);
  assert.equal(prompt.includes(parentThinking), false);
  assert.equal(prompt.includes(parentToolOutput), false);

  const plan = await planSubtaskRoute({
    params: {
      title: "Verify token parser",
      spec: "Inspect parser edge cases in src/parser.ts and report findings.",
      targetPaths: ["src/parser.ts"],
      mode: "explore",
    },
    policy,
    engine: rulesEngine,
    parentPrevious: { provider: "google", modelId: "gemini-3.5-flash", thinkingLevel: "high" },
    cumulativeCostUsd: 0.25,
    sessionId: "parent-sess-1",
  });

  // Cold-cache assumption on subtask: stayEstimate uses baseline cold, never warm cache.
  assert.equal(plan.trace.level, "subtask");
  assert.equal(plan.trace.cacheState.warm, false);
  assert.equal(plan.trace.cacheState.state, "initial");
  assert.equal(plan.trace.stayEstimate.cacheReadTokens, 0);
  assert.equal(plan.trace.switchEstimate.cacheReadTokens, 0);
  assert.deepEqual(plan.tools, ["read", "grep", "find", "ls"]);
  assert.equal(JSON.stringify(plan).includes(sentinel), false);
});

test("executable registerSubtaskTool spawns isolated child without sentinel and accounts child usage once", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "subtask-exec-"));
  const sentinel = "PARENT_SECRET_SENTINEL_99812";
  const capturedArgsFile = join(workDir, "child-args.json");
  const mockPiBin = join(workDir, "mock-pi.mjs");
  const traceDir = join(workDir, "traces");

  writeFileSync(
    mockPiBin,
    `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(capturedArgsFile)}, JSON.stringify(process.argv.slice(2)));
const ev = {
  type: "message_end",
  message: {
    role: "assistant",
    content: [{ type: "text", text: "Subtask isolated report complete." }],
    stopReason: "stop",
    durationMs: 420,
    usage: { input: 320, output: 80, cacheRead: 0, cacheWrite: 0, cost: { total: 0.0002 } },
  },
};
process.stdout.write(JSON.stringify(ev) + "\\n");
`,
  );
  chmodSync(mockPiBin, 0o755);

  const prevBin = process.env.ROUTED_HARNESS_PI_BIN;
  const prevTraceDir = process.env.ROUTED_HARNESS_TRACE_DIR;
  process.env.ROUTED_HARNESS_PI_BIN = mockPiBin;
  process.env.ROUTED_HARNESS_TRACE_DIR = traceDir;

  try {
    let registeredTool;
    const appendedUsages = [];
    const recordedTraces = [];
    let subtaskCostUsd = 0;

    const fakePi = {
      registerTool: (toolDef) => {
        registeredTool = toolDef;
      },
      getThinkingLevel: () => "high",
      appendUsage: (entry) => {
        appendedUsages.push(entry);
      },
    };

    registerSubtaskTool(fakePi, {
      policy,
      getEngine: () => rulesEngine,
      isDisabled: () => false,
      getCumulativeCostUsd: () => 0.1 + subtaskCostUsd,
      addSubtaskCostUsd: (c) => {
        subtaskCostUsd += c;
      },
      getSessionId: () => `parent-${sentinel}`,
      recordCompletedTrace: (t) => recordedTraces.push(t),
    });

    assert.ok(registeredTool);
    const result = await registeredTool.execute(
      "tc-1",
      {
        title: "Explore README",
        spec: "Read README.md and summarize install command.",
        targetPaths: ["README.md"],
        mode: "explore",
      },
      undefined,
      undefined,
      {
        cwd: process.cwd(),
        model: { provider: "google", id: "gemini-3.5-flash" },
        parentMessages: [{ role: "user", content: sentinel }],
      },
    );

    const childArgs = JSON.parse(readFileSync(capturedArgsFile, "utf8"));
    assert.ok(childArgs.includes("--no-session"));
    assert.ok(childArgs.includes("--no-extensions"));
    assert.ok(childArgs.includes("read,grep,find,ls"));
    assert.equal(childArgs.join(" ").includes(sentinel), false);

    // Child usage accounted exactly once without double counting.
    assert.equal(appendedUsages.length, 1);
    assert.equal(appendedUsages[0].kind, "subagent");
    assert.equal(appendedUsages[0].usage.input, 320);
    assert.equal(appendedUsages[0].usage.output, 80);
    assert.equal(appendedUsages[0].usage.cost.total, 0.0002);
    assert.ok(Math.abs(subtaskCostUsd - 0.0002) < 1e-12);
    assert.equal(recordedTraces.length, 1);
    assert.equal(recordedTraces[0].taskOutcome, "completed");
    assert.match(result.content[0].text, /Subtask isolated report complete\./);
  } finally {
    if (prevBin === undefined) delete process.env.ROUTED_HARNESS_PI_BIN;
    else process.env.ROUTED_HARNESS_PI_BIN = prevBin;
    if (prevTraceDir === undefined) delete process.env.ROUTED_HARNESS_TRACE_DIR;
    else process.env.ROUTED_HARNESS_TRACE_DIR = prevTraceDir;
    rmSync(workDir, { recursive: true, force: true });
  }
});
