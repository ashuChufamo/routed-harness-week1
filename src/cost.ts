import type { CostEstimate, PolicyModel, SwitchEconomicsPolicy } from "./types.ts";

function usd(tokens: number, perMillion: number): number {
  return (tokens / 1_000_000) * perMillion;
}

export function estimateCallCost(args: {
  model: PolicyModel;
  prefixTokens: number;
  newInputTokens?: number;
  outputTokens?: number;
  cacheWarm: boolean;
  writeCache?: boolean;
  switchingOverheadUsd?: number;
  prefixSource?: "measured" | "heuristic";
}): CostEstimate {
  const newInputTokens = args.newInputTokens ?? Math.max(256, Math.floor(args.prefixTokens * 0.04));
  const outputTokens = args.outputTokens ?? 900;
  const writeCache = args.writeCache ?? true;
  const switchingOverheadUsd = args.switchingOverheadUsd ?? 0;
  const cacheReadTokens = args.cacheWarm ? args.prefixTokens : 0;
  const uncachedInputTokens = args.cacheWarm ? newInputTokens : args.prefixTokens + newInputTokens;
  const cacheWriteTokens = writeCache ? uncachedInputTokens : 0;
  const inputCostUsd = usd(uncachedInputTokens, args.model.inputUsdPerMillion);
  const cacheReadCostUsd = usd(cacheReadTokens, args.model.cacheReadUsdPerMillion);
  const cacheWriteCostUsd = usd(cacheWriteTokens, args.model.cacheWriteUsdPerMillion);
  const outputCostUsd = usd(outputTokens, args.model.outputUsdPerMillion);
  return {
    inputTokens: uncachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    inputCostUsd,
    cacheReadCostUsd,
    cacheWriteCostUsd,
    outputCostUsd,
    ...(switchingOverheadUsd > 0 ? { switchingOverheadUsd } : {}),
    totalCostUsd: inputCostUsd + cacheReadCostUsd + cacheWriteCostUsd + outputCostUsd + switchingOverheadUsd,
    assumptions: [
      args.prefixSource === "measured"
        ? "prefix tokens use the latest provider-reported prompt token count"
        : "prefix tokens are estimated at chars/4 before provider usage is reported",
      "new input defaults to max(256, 4% of prefix) when not measured",
      "output defaults to 900 tokens when not measured",
      "cache-write tokens are billed at cache-write rate alongside uncached input",
      ...(switchingOverheadUsd > 0
        ? [`switching overhead of $${switchingOverheadUsd.toFixed(4)} added to switch estimate`]
        : []),
    ],
  };
}

export function estimateUsageAtModel(args: {
  model: PolicyModel;
  usage: { input: number; cacheRead: number; cacheWrite: number; output: number };
}): number {
  const { model, usage } = args;
  return (
    usd(usage.input, model.inputUsdPerMillion) +
    usd(usage.cacheRead, model.cacheReadUsdPerMillion) +
    usd(usage.cacheWrite, model.cacheWriteUsdPerMillion) +
    usd(usage.output, model.outputUsdPerMillion)
  );
}

export function calculateCacheLossUsd(args: {
  stayModel: PolicyModel;
  prefixTokens: number;
  cacheWarm: boolean;
  newInputTokens?: number;
  outputTokens?: number;
}): number {
  if (!args.cacheWarm || args.prefixTokens <= 0) return 0;
  const warmStay = estimateCallCost({
    model: args.stayModel,
    prefixTokens: args.prefixTokens,
    newInputTokens: args.newInputTokens,
    outputTokens: args.outputTokens,
    cacheWarm: true,
  });
  const coldStay = estimateCallCost({
    model: args.stayModel,
    prefixTokens: args.prefixTokens,
    newInputTokens: args.newInputTokens,
    outputTokens: args.outputTokens,
    cacheWarm: false,
  });
  return Math.max(0, coldStay.totalCostUsd - warmStay.totalCostUsd);
}

export function switchIsWorthIt(args: {
  stay: CostEstimate;
  switchCost: CostEstimate;
  cacheWarm: boolean;
  minimumSavingsUsd?: number;
  minimumSavingsRatio?: number;
  switchEconomics?: SwitchEconomicsPolicy;
}): { allowed: boolean; savingsUsd: number; savingsRatio: number; thresholdLabel: string; reason: string } {
  const minUsd =
    args.switchEconomics !== undefined
      ? args.cacheWarm
        ? args.switchEconomics.warmMinimumSavingsUsd
        : args.switchEconomics.coldMinimumSavingsUsd
      : args.minimumSavingsUsd ?? 0;
  const minRatio =
    args.switchEconomics !== undefined
      ? args.cacheWarm
        ? args.switchEconomics.warmMinimumSavingsRatio
        : args.switchEconomics.coldMinimumSavingsRatio
      : args.minimumSavingsRatio ?? 0;
  const thresholdLabel = args.cacheWarm ? "warm-cache" : "cold-cache";
  const savingsUsd = args.stay.totalCostUsd - args.switchCost.totalCostUsd;
  const savingsRatio = args.stay.totalCostUsd > 0 ? savingsUsd / args.stay.totalCostUsd : 0;
  const allowed = savingsUsd >= minUsd && savingsRatio >= minRatio;
  return {
    allowed,
    savingsUsd,
    savingsRatio,
    thresholdLabel,
    reason: allowed
      ? `${thresholdLabel} estimated savings $${savingsUsd.toFixed(4)} (${(savingsRatio * 100).toFixed(1)}%) meet switch threshold`
      : `${thresholdLabel} estimated savings $${savingsUsd.toFixed(4)} (${(savingsRatio * 100).toFixed(1)}%) below switch threshold`,
  };
}
