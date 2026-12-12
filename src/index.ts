import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createHostedClassifierEngine } from "./engines/classifier.ts";
import { costAwareEngine } from "./engines/costAware.ts";
import { rulesEngine } from "./engines/rules.ts";
import { loadPolicy } from "./policy.ts";
import { formatReceipt, formatRecentDecisions } from "./receipt.ts";
import { makeRoute } from "./router.ts";
import { registerSubtaskTool } from "./subtask.ts";
import { appendDecisionTrace, traceDir, writeReceiptFile } from "./trace.ts";
import type { ActualUsage, DecisionEngine, DecisionTrace } from "./types.ts";

function usageFromAssistantMessage(message: any): ActualUsage | undefined {
  if (message?.role !== "assistant" || !message.usage) return undefined;
  return {
    input: message.usage.input ?? 0,
    output: message.usage.output ?? 0,
    cacheRead: message.usage.cacheRead ?? 0,
    cacheWrite: message.usage.cacheWrite ?? 0,
    cost: message.usage.cost?.total ?? 0,
    provider: String(message.provider ?? ""),
    modelId: String(message.model ?? ""),
    stopReason: message.stopReason,
    durationMs: message.durationMs,
  };
}

function readTraceRows(path: string, sessionId?: string): DecisionTrace[] {
  try {
    const all = readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as DecisionTrace);
    if (!sessionId) return all;
    const filtered = all.filter((r) => r.sessionId === sessionId);
    return filtered.length ? filtered : all;
  } catch {
    return [];
  }
}

export default function routedHarness(pi: ExtensionAPI) {
  const policy = loadPolicy();
  const engines: Record<string, DecisionEngine> = {
    rules: rulesEngine,
    "cost-aware-rules": costAwareEngine,
    "hosted-classifier": createHostedClassifierEngine(),
  };
  const engineName = process.env.ROUTED_HARNESS_ENGINE ?? "rules";
  const decisionsFile = join(traceDir(), "decisions.jsonl");
  const pendingDecisions: DecisionTrace[] = [];
  const completedSessionTraces: DecisionTrace[] = [];
  let disabled = false;
  let compactionResetPending = false;
  let sessionCostUsd = 0;
  let subtaskCostUsd = 0;
  let activeSessionId: string | undefined;

  const getEngine = () => engines[engineName] ?? engines.rules;

  pi.registerVirtualModel({
    provider: "router",
    id: "auto",
    name: "Routed Harness Auto",
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    route: makeRoute({
      policy,
      engines,
      engineName,
      isDisabled: () => disabled,
      getExtraCostUsd: () => subtaskCostUsd,
      consumeCompactionReset: () => {
        const pending = compactionResetPending;
        compactionResetPending = false;
        return pending;
      },
      getSessionId: () => activeSessionId,
      onDecision: (trace) => pendingDecisions.push(trace),
      onBlockedDecision: (trace) => {
        appendDecisionTrace(trace);
        completedSessionTraces.push(trace);
      },
    }),
  });

  registerSubtaskTool(pi, {
    policy,
    getEngine,
    isDisabled: () => disabled,
    getCumulativeCostUsd: () => sessionCostUsd + subtaskCostUsd,
    addSubtaskCostUsd: (costUsd) => {
      subtaskCostUsd += costUsd;
    },
    getSessionId: () => activeSessionId,
    recordCompletedTrace: (trace) => {
      completedSessionTraces.push(trace);
    },
  });

  pi.on("session_compact", async () => {
    compactionResetPending = true;
  });

  pi.on("message_end", async (event) => {
    const usage = usageFromAssistantMessage(event.message);
    if (!usage) return;
    sessionCostUsd += usage.cost;
    let matchIndex = pendingDecisions.findIndex(
      (decision) => decision.selected.provider === usage.provider && decision.selected.modelId === usage.modelId,
    );
    if (matchIndex < 0 && pendingDecisions.length > 0) {
      // Fallback to FIFO match if provider mapped response model id.
      matchIndex = 0;
    }
    if (matchIndex < 0) return;
    const [decision] = pendingDecisions.splice(matchIndex, 1);
    decision.actualUsage = usage;
    decision.taskOutcome = usage.stopReason ?? "responded";
    appendDecisionTrace(decision);
    completedSessionTraces.push(decision);
  });

  pi.on("agent_settled", async (event, ctx) => {
    const outcome = event.aborted ? "aborted" : "settled";
    while (pendingDecisions.length) {
      const pending = pendingDecisions.shift()!;
      pending.taskOutcome = outcome;
      appendDecisionTrace(pending);
      completedSessionTraces.push(pending);
    }
    const rows = completedSessionTraces.length
      ? completedSessionTraces
      : readTraceRows(decisionsFile, activeSessionId);
    const receiptText = formatReceipt(rows, policy);
    writeReceiptFile(receiptText);
    ctx.ui.notify(receiptText, "info");
  });

  pi.registerCommand("route", {
    description: "Explain recent routed-harness decisions in plain words",
    handler: async (args, ctx) => {
      const count = Math.max(1, Number.parseInt(String(args ?? "").trim(), 10) || 5);
      const rows = completedSessionTraces.length
        ? completedSessionTraces
        : readTraceRows(decisionsFile, activeSessionId);
      ctx.ui.notify(formatRecentDecisions(rows, count), "info");
    },
  });

  pi.registerCommand("receipt", {
    description: "Show current task routing receipt (model mix, cache hit rate, Config A estimate)",
    handler: async (_args, ctx) => {
      const rows = completedSessionTraces.length
        ? completedSessionTraces
        : readTraceRows(decisionsFile, activeSessionId);
      ctx.ui.notify(formatReceipt(rows, policy), "info");
    },
  });

  pi.registerCommand("routeoff", {
    description: "Disable routing and pin the configured fallback model",
    handler: async (_args, ctx) => {
      disabled = true;
      const pinned = policy.routingOffPinnedModel;
      const model = ctx.modelRegistry.find(pinned.provider, pinned.modelId);
      if (model) await pi.setModel(model);
      ctx.ui.setStatus("routed-harness", `router:off pinned:${pinned.provider}/${pinned.modelId}`);
      ctx.ui.notify(`Routing disabled; pinned to ${pinned.provider}/${pinned.modelId}`, "warning");
    },
  });

  pi.registerCommand("routeon", {
    description: "Re-enable routed-harness routing",
    handler: async (_args, ctx) => {
      disabled = false;
      const virtual = ctx.modelRegistry.find("router", "auto");
      if (virtual) await pi.setModel(virtual);
      ctx.ui.setStatus("routed-harness", `router:${engineName} policy:${policy.version}`);
      ctx.ui.notify("Routing re-enabled on router/auto", "info");
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    activeSessionId =
      typeof ctx?.sessionManager?.getSessionId === "function" ? ctx.sessionManager.getSessionId() : undefined;
    ctx.ui.setStatus("routed-harness", `router:${engineName} policy:${policy.version}`);
  });
}
