import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { costAwareEngine } from "./engines/costAware.ts";
import { rulesEngine } from "./engines/rules.ts";
import { loadPolicy } from "./policy.ts";
import { makeRoute } from "./router.ts";
import { appendDecisionTrace, traceDir } from "./trace.ts";
import type { DecisionTrace } from "./types.ts";

function lastLines(path: string, count: number): string {
  try {
    const lines = readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
    return lines.slice(-count).map((line) => {
      const rec = JSON.parse(line);
      return [
        rec.timestamp,
        rec.requestReason,
        `${rec.previous ? `${rec.previous.provider}/${rec.previous.modelId}` : "none"}`,
        "→",
        `${rec.selected.provider}/${rec.selected.modelId}:${rec.selected.thinkingLevel}`,
        `rule=${rec.policyRuleFired}`,
        `est_stay=$${rec.stayEstimate.totalCostUsd.toFixed(4)}`,
        `est_selected=$${rec.switchEstimate.totalCostUsd.toFixed(4)}`,
        rec.actualUsage ? `actual=$${rec.actualUsage.cost.toFixed(4)}` : "actual=pending",
        `why=${rec.engineOutput.rationale}`,
      ].join(" ");
    }).join("\n");
  } catch (error) {
    return `No route decisions readable yet: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function usageFromAssistantMessage(message: any) {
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

function readTraceRows(path: string): DecisionTrace[] {
  try {
    return readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as DecisionTrace);
  } catch {
    return [];
  }
}

function receipt(rows: DecisionTrace[]): string {
  if (!rows.length) return "No routed decisions recorded for this run.";
  const actualCost = rows.reduce((sum, row) => sum + (row.actualUsage?.cost ?? 0), 0);
  const estimatedSelectedCost = rows.reduce((sum, row) => sum + row.switchEstimate.totalCostUsd, 0);
  const estimatedStayCost = rows.reduce((sum, row) => sum + row.stayEstimate.totalCostUsd, 0);
  let switches = 0;
  for (const row of rows) {
    if (row.previous && (row.previous.provider !== row.selected.provider || row.previous.modelId !== row.selected.modelId)) switches++;
  }
  const rules = new Map<string, number>();
  for (const row of rows) rules.set(row.policyRuleFired, (rules.get(row.policyRuleFired) ?? 0) + 1);
  const topRules = [...rules.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([rule, count]) => `${rule}=${count}`).join(", ");
  return [
    `Routed receipt: decisions=${rows.length}, switches=${switches}`,
    `actual cost=$${actualCost.toFixed(4)}; estimated selected=$${estimatedSelectedCost.toFixed(4)}; estimated stay=$${estimatedStayCost.toFixed(4)}`,
    `rules: ${topRules}`,
  ].join("\n");
}

export default function routedHarness(pi: ExtensionAPI) {
  const policy = loadPolicy();
  const engines = { rules: rulesEngine, "cost-aware-rules": costAwareEngine };
  const engineName = process.env.ROUTED_HARNESS_ENGINE ?? "rules";
  const decisionsFile = join(traceDir(), "decisions.jsonl");
  const pendingDecisions: DecisionTrace[] = [];
  let disabled = false;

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
      onDecision: (trace) => pendingDecisions.push(trace),
    }),
  });

  pi.on("message_end", async (event) => {
    const usage = usageFromAssistantMessage(event.message);
    if (!usage) return;
    const matchIndex = pendingDecisions.findIndex(
      (decision) => decision.selected.provider === usage.provider && decision.selected.modelId === usage.modelId,
    );
    if (matchIndex < 0) return;
    const [decision] = pendingDecisions.splice(matchIndex, 1);
    decision.actualUsage = usage;
    appendDecisionTrace(decision);
  });

  pi.on("agent_settled", async (_event, ctx) => {
    while (pendingDecisions.length) appendDecisionTrace(pendingDecisions.shift()!);
    ctx.ui.notify(receipt(readTraceRows(decisionsFile)), "info");
  });

  pi.registerCommand("route", {
    description: "Explain recent routed-harness decisions",
    handler: async (_args, ctx) => {
      ctx.ui.notify(lastLines(decisionsFile, 5), "info");
    },
  });

  pi.registerCommand("routeoff", {
    description: "Disable routing and pin the configured fallback model",
    handler: async (_args, ctx) => {
      disabled = true;
      const pinned = policy.routingOffPinnedModel;
      const model = ctx.modelRegistry.find(pinned.provider, pinned.modelId);
      if (model) await pi.setModel(model);
      ctx.ui.notify(`Routing disabled; pinned to ${pinned.provider}/${pinned.modelId}`, "warning");
    },
  });

  pi.registerCommand("routeon", {
    description: "Re-enable routed-harness routing",
    handler: async (_args, ctx) => {
      disabled = false;
      ctx.ui.notify("Routing re-enabled; select router/auto if it is not already selected", "info");
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    ctx.ui.setStatus("routed-harness", `router:${engineName} policy:${policy.version}`);
  });
}
