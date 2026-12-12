import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { ExtensionAPI, JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { evaluateDecision, PolicyViolationError } from "./router.ts";
import { appendDecisionTrace } from "./trace.ts";
import type {
  ActualUsage,
  DecisionEngine,
  DecisionTrace,
  RouterPolicy,
  SessionFeatures,
  SubtaskMode,
} from "./types.ts";

export interface SubtaskParams {
  title: string;
  spec: string;
  targetPaths?: string[];
  mode?: SubtaskMode;
  cwd?: string;
}

export interface SubtaskPlanResult {
  trace: DecisionTrace;
  prompt: string;
  tools: string[];
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const overrideBin = process.env.ROUTED_HARNESS_PI_BIN;
  if (overrideBin) {
    return { command: overrideBin, args };
  }
  const currentScript = process.argv[1];
  const isBunVirtualScript =
    currentScript !== undefined &&
    (currentScript.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(currentScript));
  if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }
  const localPi = path.resolve(process.cwd(), "node_modules/.bin/pi");
  if (fs.existsSync(localPi)) {
    return { command: localPi, args };
  }
  return { command: "pi", args };
}

export function buildSubtaskSpecPrompt(params: SubtaskParams): string {
  const mode = params.mode ?? "implement";
  const targets = params.targetPaths?.length ? params.targetPaths.join(", ") : "(not specified)";
  return [
    `# Sub-task: ${params.title}`,
    `Mode: ${mode}`,
    `Target paths: ${targets}`,
    "",
    "## Written Spec",
    params.spec.trim(),
    "",
    "## Constraints",
    "- You are running in an isolated fresh context without parent conversation history.",
    "- Inspect only what is needed for the written spec and report exact file paths, commands run, and verification results.",
  ].join("\n");
}

export async function planSubtaskRoute(args: {
  params: SubtaskParams;
  policy: RouterPolicy;
  engine: DecisionEngine;
  parentPrevious?: { provider: string; modelId: string; thinkingLevel?: string };
  cumulativeCostUsd: number;
  sessionId?: string;
}): Promise<SubtaskPlanResult> {
  const mode: SubtaskMode = args.params.mode ?? "implement";
  const targetPaths = args.params.targetPaths ?? [];
  const prompt = buildSubtaskSpecPrompt({ ...args.params, mode, targetPaths });
  const corpus = `${args.params.title}\n${targetPaths.join("\n")}\n${args.params.spec}`;
  const sensitiveMatches = args.policy.sensitivePathPatterns.filter((pattern) =>
    new RegExp(pattern, "i").test(corpus),
  );

  const features: SessionFeatures = {
    userText: prompt.slice(0, 16000),
    latestText: prompt.slice(0, 8000),
    turnCount: 0,
    failedCommands: 0,
    failingTests: 0,
    repeatedEditRegions: 0,
    turnsWithoutProgress: 0,
    consecutiveProgressTurns: 0,
    sensitive: sensitiveMatches.length > 0,
    sensitiveMatches,
    compactionCount: 0,
    prefixTokensEstimate: Math.ceil(prompt.length / 4),
    cumulativeCostUsd: args.cumulativeCostUsd,
  };

  const { trace } = await evaluateDecision({
    level: "subtask",
    reason: "subtask",
    features,
    previous: args.parentPrevious,
    subtask: {
      title: args.params.title,
      mode,
      targetPaths,
      specChars: prompt.length,
    },
    policy: args.policy,
    engine: args.engine,
    compactionCount: 0,
    sessionId: args.sessionId,
  });

  const tools =
    mode === "explore"
      ? ["read", "grep", "find", "ls"]
      : mode === "verify"
        ? ["read", "grep", "find", "ls", "bash"]
        : ["read", "bash", "edit", "write", "grep", "find", "ls"];

  return { trace, prompt, tools };
}

interface ChildRunOutcome {
  exitCode: number | null;
  finalOutput: string;
  stderr: string;
  usage: ActualUsage;
  rawMessages: any[];
}

async function runIsolatedSubtask(args: {
  cwd: string;
  provider: string;
  modelId: string;
  thinkingLevel: string;
  tools: string[];
  prompt: string;
  signal?: AbortSignal;
}): Promise<ChildRunOutcome> {
  const cliArgs = [
    "--mode",
    "json",
    "-p",
    "--no-session",
    "--no-extensions",
    "--provider",
    args.provider,
    "--model",
    args.modelId,
    "--thinking",
    args.thinkingLevel,
    "--tools",
    args.tools.join(","),
    args.prompt,
  ];

  const invocation = getPiInvocation(cliArgs);
  const rawMessages: any[] = [];
  let stderr = "";
  let buffer = "";

  const usage: ActualUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    provider: args.provider,
    modelId: args.modelId,
  };

  const processLine = (line: string) => {
    if (!line.trim()) return;
    let event: JsonAgentSessionEvent;
    try {
      event = JSON.parse(line) as JsonAgentSessionEvent;
    } catch {
      return;
    }
    if (event.type !== "message_end") return;
    const msg: any = event.message;
    rawMessages.push(msg);
    if (msg?.role === "assistant" && msg.usage) {
      usage.input += msg.usage.input ?? 0;
      usage.output += msg.usage.output ?? 0;
      usage.cacheRead += msg.usage.cacheRead ?? 0;
      usage.cacheWrite += msg.usage.cacheWrite ?? 0;
      usage.cost += msg.usage.cost?.total ?? 0;
      usage.stopReason = msg.stopReason;
      if (typeof msg.durationMs === "number") usage.durationMs = (usage.durationMs ?? 0) + msg.durationMs;
    }
  };

  const exitCode = await new Promise<number | null>((resolve) => {
    const proc = spawn(invocation.command, invocation.args, {
      cwd: args.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const onAbort = () => {
      proc.kill("SIGTERM");
    };
    if (args.signal) {
      if (args.signal.aborted) onAbort();
      else args.signal.addEventListener("abort", onAbort, { once: true });
    }

    proc.stdout?.on("data", (chunk) => {
      const lines = chunk.toString().split("\n");
      lines[0] = buffer + lines[0];
      buffer = lines.pop() || "";
      for (const line of lines) processLine(line);
    });
    proc.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    proc.on("close", (code) => {
      if (buffer.trim()) processLine(buffer);
      if (args.signal) args.signal.removeEventListener("abort", onAbort);
      resolve(code);
    });
    proc.on("error", (err) => {
      stderr += `\n${err.message}`;
      if (args.signal) args.signal.removeEventListener("abort", onAbort);
      resolve(1);
    });
  });

  let finalOutput = "";
  for (let i = rawMessages.length - 1; i >= 0; i--) {
    const msg = rawMessages[i];
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      const text = msg.content.flatMap((p: any) => (p?.type === "text" ? [p.text ?? ""] : [])).join("\n");
      if (text.trim()) {
        finalOutput = text;
        break;
      }
    }
  }

  return { exitCode, finalOutput, stderr, usage, rawMessages };
}

const SubtaskSchema = Type.Object({
  title: Type.String({ description: "Short title for the delegated sub-task" }),
  spec: Type.String({ description: "Self-contained written specification for the isolated child context" }),
  targetPaths: Type.Optional(
    Type.Array(Type.String(), { description: "Repository paths the sub-task touches or inspects" }),
  ),
  mode: Type.Optional(
    StringEnum(["explore", "implement", "verify"] as const, {
      description: "explore (read-only), verify (read + bash), or implement (full tools)",
      default: "implement",
    }),
  ),
  cwd: Type.Optional(Type.String({ description: "Optional working directory relative to session cwd" })),
});

function normalizeMode(raw: unknown): SubtaskMode {
  return raw === "explore" || raw === "verify" || raw === "implement" ? raw : "implement";
}

export function registerSubtaskTool(
  pi: ExtensionAPI,
  deps: {
    policy: RouterPolicy;
    getEngine: () => DecisionEngine;
    isDisabled: () => boolean;
    getCumulativeCostUsd: () => number;
    addSubtaskCostUsd: (costUsd: number) => void;
    getSessionId: () => string | undefined;
    recordCompletedTrace: (trace: DecisionTrace) => void;
  },
) {
  pi.registerTool({
    name: "subtask",
    label: "Routed Sub-Task",
    description:
      "Delegate a focused sub-task with a written spec into a fresh isolated Pi context routed independently under policy.",
    parameters: SubtaskSchema,
    async execute(_toolCallId, rawParams, signal, _onUpdate, ctx) {
      const params: SubtaskParams = {
        title: rawParams.title,
        spec: rawParams.spec,
        targetPaths: rawParams.targetPaths,
        mode: normalizeMode(rawParams.mode),
        cwd: rawParams.cwd,
      };
      const engine = deps.getEngine();
      const effectiveCwd = path.resolve(ctx.cwd, params.cwd ?? ".");
      const currentModel = ctx.model;
      const parentPrevious = currentModel
        ? {
            provider: currentModel.provider,
            modelId: currentModel.id,
            thinkingLevel: pi.getThinkingLevel(),
          }
        : undefined;

      let selectedProvider: string;
      let selectedModelId: string;
      let selectedThinking: string;
      let trace: DecisionTrace | undefined;
      let tools: string[];
      let prompt: string;

      if (deps.isDisabled()) {
        const pinned = deps.policy.routingOffPinnedModel;
        selectedProvider = pinned.provider;
        selectedModelId = pinned.modelId;
        selectedThinking = pinned.thinkingLevel;
        prompt = buildSubtaskSpecPrompt(params);
        tools =
          params.mode === "explore"
            ? ["read", "grep", "find", "ls"]
            : params.mode === "verify"
              ? ["read", "grep", "find", "ls", "bash"]
              : ["read", "bash", "edit", "write", "grep", "find", "ls"];
      } else {
        try {
          const planned = await planSubtaskRoute({
            params,
            policy: deps.policy,
            engine,
            parentPrevious,
            cumulativeCostUsd: deps.getCumulativeCostUsd(),
            sessionId: deps.getSessionId(),
          });
          trace = planned.trace;
          prompt = planned.prompt;
          tools = planned.tools;
          selectedProvider = trace.selected.provider;
          selectedModelId = trace.selected.modelId;
          selectedThinking = trace.selected.thinkingLevel;
        } catch (err) {
          if (err instanceof PolicyViolationError && err.trace) {
            appendDecisionTrace(err.trace);
            deps.recordCompletedTrace(err.trace);
          }
          throw err;
        }
      }

      const outcome = await runIsolatedSubtask({
        cwd: effectiveCwd,
        provider: selectedProvider,
        modelId: selectedModelId,
        thinkingLevel: selectedThinking,
        tools,
        prompt,
        signal,
      });

      deps.addSubtaskCostUsd(outcome.usage.cost);

      // Append child usage into parent Pi session totals.
      const lastAssistant = [...outcome.rawMessages].reverse().find((m) => m?.role === "assistant" && m.usage);
      if (lastAssistant?.usage) {
        pi.appendUsage({
          kind: "subagent",
          provider: selectedProvider,
          model: selectedModelId,
          usage: {
            ...lastAssistant.usage,
            input: outcome.usage.input,
            output: outcome.usage.output,
            cacheRead: outcome.usage.cacheRead,
            cacheWrite: outcome.usage.cacheWrite,
            totalTokens:
              outcome.usage.input +
              outcome.usage.output +
              outcome.usage.cacheRead +
              outcome.usage.cacheWrite,
            cost: {
              ...lastAssistant.usage.cost,
              total: outcome.usage.cost,
            },
          },
          note: params.title,
        });
      }

      if (trace) {
        trace.actualUsage = outcome.usage;
        trace.taskOutcome = outcome.exitCode === 0 ? "completed" : `failed(exit=${outcome.exitCode})`;
        appendDecisionTrace(trace);
        deps.recordCompletedTrace(trace);
      }

      const summaryHeader = `[subtask ${selectedProvider}/${selectedModelId}:${selectedThinking} cost=$${outcome.usage.cost.toFixed(4)} exit=${outcome.exitCode}]`;
      const body = outcome.finalOutput || outcome.stderr.trim() || "(no output)";
      return {
        content: [{ type: "text", text: `${summaryHeader}\n\n${body}` }],
        details: {
          title: params.title,
          mode: params.mode ?? "implement",
          model: `${selectedProvider}/${selectedModelId}`,
          thinkingLevel: selectedThinking,
          exitCode: outcome.exitCode,
          usage: outcome.usage,
          decisionId: trace?.decisionId,
        },
      };
    },
  });
}
