import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { PolicyModel, RouterPolicy, SwitchEconomicsPolicy } from "./types.ts";

export function loadPolicy(path = process.env.ROUTED_HARNESS_POLICY ?? "policy/router-policy.json"): RouterPolicy {
  const fullPath = resolve(process.cwd(), path);
  const raw = JSON.parse(readFileSync(fullPath, "utf8")) as RouterPolicy;
  validatePolicy(raw);
  return raw;
}

export function resolveSwitchEconomics(policy: RouterPolicy): SwitchEconomicsPolicy {
  const cfg = policy.switchEconomics ?? {};
  return {
    warmMinimumSavingsUsd: cfg.warmMinimumSavingsUsd ?? policy.minimumSavingsUsdToSwitch,
    warmMinimumSavingsRatio: cfg.warmMinimumSavingsRatio ?? policy.minimumSavingsRatioToSwitch,
    coldMinimumSavingsUsd: cfg.coldMinimumSavingsUsd ?? 0.0,
    coldMinimumSavingsRatio: cfg.coldMinimumSavingsRatio ?? 0.02,
    switchingOverheadUsd: cfg.switchingOverheadUsd ?? 0.0,
  };
}

export function validatePolicy(policy: RouterPolicy): void {
  if (!policy.version) throw new Error("policy.version is required");
  if (!Array.isArray(policy.models) || policy.models.length < 2) throw new Error("policy requires at least two models");
  const providers = new Set(policy.models.map((m) => m.provider));
  if (providers.size < 2) throw new Error("policy model pool must include at least two providers");
  const prices = policy.models.map((m) => m.inputUsdPerMillion);
  if (Math.max(...prices) < Math.min(...prices) * 3) {
    throw new Error("most expensive model must cost at least 3x cheapest input token price");
  }
  if (!(policy.costCeilingUsdPerTask > 0)) throw new Error("policy.costCeilingUsdPerTask must be positive");
  if (!(policy.latencyTargetMsPerCall > 0)) throw new Error("policy.latencyTargetMsPerCall must be positive");
  const econ = resolveSwitchEconomics(policy);
  if (econ.warmMinimumSavingsUsd < 0 || econ.coldMinimumSavingsUsd < 0 || econ.switchingOverheadUsd < 0) {
    throw new Error("switchEconomics USD thresholds and overhead must be non-negative");
  }
  if (econ.warmMinimumSavingsRatio < 0 || econ.coldMinimumSavingsRatio < 0) {
    throw new Error("switchEconomics savings ratios must be non-negative");
  }
  for (const model of policy.models) validateModel(model);
}

function validateModel(model: PolicyModel): void {
  for (const key of ["provider", "modelId"] as const) {
    if (!model[key]) throw new Error(`policy model missing ${key}`);
  }
  for (const key of [
    "inputUsdPerMillion",
    "outputUsdPerMillion",
    "cacheReadUsdPerMillion",
    "cacheWriteUsdPerMillion",
    "cacheLifetimeSeconds",
  ] as const) {
    if (!(model[key] >= 0)) throw new Error(`policy model ${model.provider}/${model.modelId} invalid ${key}`);
  }
}

export function findPolicyModel(policy: RouterPolicy, provider: string, modelId: string): PolicyModel | undefined {
  return policy.models.find((m) => m.provider === provider && m.modelId === modelId);
}

export function strongestModel(policy: RouterPolicy): PolicyModel {
  return [...policy.models].sort((a, b) => b.tier - a.tier || b.inputUsdPerMillion - a.inputUsdPerMillion)[0];
}

export function cheapestModel(policy: RouterPolicy): PolicyModel {
  return [...policy.models].sort((a, b) => a.tier - b.tier || a.inputUsdPerMillion - b.inputUsdPerMillion)[0];
}

export function minimumTierModel(policy: RouterPolicy, minTier: number, preferredProvider?: string): PolicyModel {
  const eligible = policy.models
    .filter((m) => m.tier >= minTier)
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.inputUsdPerMillion !== b.inputUsdPerMillion) return a.inputUsdPerMillion - b.inputUsdPerMillion;
      if (preferredProvider) {
        const aPref = a.provider === preferredProvider ? 0 : 1;
        const bPref = b.provider === preferredProvider ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
      }
      return 0;
    });
  return eligible[0] ?? strongestModel(policy);
}
