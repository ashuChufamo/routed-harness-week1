import { estimateCallCost, estimateUsageAtModel } from "./cost.ts";
import { strongestModel } from "./policy.ts";
import type { DecisionTrace, RouterPolicy } from "./types.ts";

export function formatRecentDecisions(rows: readonly DecisionTrace[], count = 5): string {
  if (!rows.length) return "No route decisions recorded yet.";
  return rows
    .slice(-count)
    .map((rec) => {
      const prev = rec.previous ? `${rec.previous.provider}/${rec.previous.modelId}` : "cold-start";
      const sel = `${rec.selected.provider}/${rec.selected.modelId}:${rec.selected.thinkingLevel}`;
      const usageStr = rec.actualUsage
        ? `actual=$${rec.actualUsage.cost.toFixed(4)} (in=${rec.actualUsage.input}, cacheRead=${rec.actualUsage.cacheRead}, cacheWrite=${rec.actualUsage.cacheWrite}, out=${rec.actualUsage.output})`
        : "actual=pending";
      const prefix = rec.level === "subtask" ? `[subtask:${rec.subtask?.title ?? "unnamed"}]` : `[${rec.requestReason}]`;
      const cacheStateTag = rec.cacheState.state ?? (rec.cacheState.warm ? "warm" : "cold");
      return [
        `${rec.timestamp} ${prefix} ${prev} -> ${sel}`,
        `  rule=${rec.policyRuleFired} engine=${rec.engineName} cacheWarm=${rec.cacheState.warm} state=${cacheStateTag}${rec.cacheState.compactionSinceLastCall ? " (compaction-reset)" : ""}`,
        `  est_stay=$${rec.stayEstimate.totalCostUsd.toFixed(4)} est_selected=$${rec.switchEstimate.totalCostUsd.toFixed(4)} ${usageStr}`,
        `  why: ${rec.engineOutput.rationale}`,
      ].join("\n");
    })
    .join("\n");
}

export function formatReceipt(rows: readonly DecisionTrace[], policy: RouterPolicy): string {
  if (!rows.length) return "No routed decisions recorded for this run.";

  const configAModel = strongestModel(policy);
  let actualCost = 0;
  let estimatedSelectedCost = 0;
  let configAEstimatedCost = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalOutput = 0;
  let switches = 0;
  let subtaskDecisions = 0;

  const modelMix = new Map<string, { calls: number; costUsd: number }>();
  const rules = new Map<string, number>();

  for (const row of rows) {
    if (row.level === "subtask") subtaskDecisions++;
    if (
      row.level === "session" &&
      row.previous &&
      (row.previous.provider !== row.selected.provider || row.previous.modelId !== row.selected.modelId)
    ) {
      switches++;
    }

    const key = `${row.selected.provider}/${row.selected.modelId}`;
    const entry = modelMix.get(key) ?? { calls: 0, costUsd: 0 };
    entry.calls += 1;

    estimatedSelectedCost += row.switchEstimate.totalCostUsd;
    if (row.actualUsage) {
      actualCost += row.actualUsage.cost;
      entry.costUsd += row.actualUsage.cost;
      totalInput += row.actualUsage.input;
      totalCacheRead += row.actualUsage.cacheRead;
      totalCacheWrite += row.actualUsage.cacheWrite;
      totalOutput += row.actualUsage.output;
      configAEstimatedCost += estimateUsageAtModel({
        model: configAModel,
        usage: row.actualUsage,
      });
    } else {
      entry.costUsd += row.switchEstimate.totalCostUsd;
      configAEstimatedCost += estimateCallCost({
        model: configAModel,
        prefixTokens:
          row.engineInputs.features.lastPromptTokens ?? row.engineInputs.features.prefixTokensEstimate,
        cacheWarm: row.cacheState.warm,
      }).totalCostUsd;
    }
    modelMix.set(key, entry);
    rules.set(row.policyRuleFired, (rules.get(row.policyRuleFired) ?? 0) + 1);
  }

  const promptTokens = totalInput + totalCacheRead + totalCacheWrite;
  const cacheHitRate = promptTokens > 0 ? totalCacheRead / promptTokens : 0;
  const mixSummary = [...modelMix.entries()]
    .sort((a, b) => b[1].calls - a[1].calls)
    .map(([model, stats]) => `${model}: ${stats.calls} call(s) ($${stats.costUsd.toFixed(4)})`)
    .join("; ");
  const topRules = [...rules.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([rule, count]) => `${rule}=${count}`)
    .join(", ");

  const estSavingsVsA = configAEstimatedCost - actualCost;
  return [
    `Routed receipt: decisions=${rows.length} (session=${rows.length - subtaskDecisions}, subtask=${subtaskDecisions}), switches=${switches}`,
    `model mix: ${mixSummary}`,
    `actual cost=$${actualCost.toFixed(4)} (estimated selected=$${estimatedSelectedCost.toFixed(4)})`,
    `tokens: input=${totalInput}, cacheRead=${totalCacheRead}, cacheWrite=${totalCacheWrite}, output=${totalOutput}, cacheHitRate=${(cacheHitRate * 100).toFixed(1)}%`,
    `estimated pinned Config A (${configAModel.provider}/${configAModel.modelId}) cost=$${configAEstimatedCost.toFixed(4)} [ESTIMATE] (estimated delta=$${estSavingsVsA.toFixed(4)})`,
    `rules: ${topRules}`,
  ].join("\n");
}
