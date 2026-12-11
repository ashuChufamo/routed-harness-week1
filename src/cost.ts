import type { CostEstimate, PolicyModel } from "./types.ts";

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
  prefixSource?: "measured" | "heuristic";
}): CostEstimate {
  const newInputTokens = args.newInputTokens ?? Math.max(256, Math.floor(args.prefixTokens * 0.04));
  const outputTokens = args.outputTokens ?? 900;
  const writeCache = args.writeCache ?? true;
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
    totalCostUsd: inputCostUsd + cacheReadCostUsd + cacheWriteCostUsd + outputCostUsd,
    assumptions: [
      args.prefixSource === "measured"
        ? "prefix tokens use the latest provider-reported prompt token count"
        : "prefix tokens are estimated at chars/4 before provider usage is reported",
      "new input defaults to max(256, 4% of prefix) when not measured",
      "output defaults to 900 tokens when not measured",
      "cache-write tokens are billed at cache-write rate alongside uncached input",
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

export function switchIsWorthIt(args: {
  stay: CostEstimate;
  switchCost: CostEstimate;
  minimumSavingsUsd: number;
  minimumSavingsRatio: number;
}): { allowed: boolean; savingsUsd: number; savingsRatio: number; reason: string } {
  const savingsUsd = args.stay.totalCostUsd - args.switchCost.totalCostUsd;
  const savingsRatio = args.stay.totalCostUsd > 0 ? savingsUsd / args.stay.totalCostUsd : 0;
  const allowed = savingsUsd >= args.minimumSavingsUsd && savingsRatio >= args.minimumSavingsRatio;
  return {
    allowed,
    savingsUsd,
    savingsRatio,
    reason: allowed
      ? `estimated savings $${savingsUsd.toFixed(4)} (${(savingsRatio * 100).toFixed(1)}%) meet switch threshold`
      : `estimated savings $${savingsUsd.toFixed(4)} (${(savingsRatio * 100).toFixed(1)}%) below switch threshold`,
  };
}
