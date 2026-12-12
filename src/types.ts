export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type RoutingLevel = "session" | "subtask";

export type SubtaskMode = "explore" | "implement" | "verify";

export type CacheStateStatus = "initial" | "warm" | "expired" | "compacted" | "cross-provider";

export interface SwitchEconomicsPolicy {
  warmMinimumSavingsUsd: number;
  warmMinimumSavingsRatio: number;
  coldMinimumSavingsUsd: number;
  coldMinimumSavingsRatio: number;
  switchingOverheadUsd: number;
}

export interface PolicyModel {
  provider: string;
  modelId: string;
  tier: number;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  cacheReadUsdPerMillion: number;
  cacheWriteUsdPerMillion: number;
  cacheLifetimeSeconds: number;
}

export interface RouterPolicy {
  version: string;
  costCeilingUsdPerTask: number;
  latencyTargetMsPerCall: number;
  minimumSavingsUsdToSwitch: number;
  minimumSavingsRatioToSwitch: number;
  switchEconomics?: Partial<SwitchEconomicsPolicy>;
  noSwitchRetry: boolean;
  routingOffPinnedModel: {
    provider: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
  };
  sensitivePathPatterns: string[];
  models: PolicyModel[];
  floors: {
    defaultMinimumTier: number;
    sensitiveMinimumTier: number;
    failedStepUpMinimumTier: number;
  };
  stepDown: {
    requireConsecutiveProgressTurns: number;
    neverBelowTier: number;
  };
}

export interface ToolCallOrigin {
  provider: string;
  modelId: string;
  hasThoughtSignature: boolean;
}

export interface SessionFeatures {
  userText: string;
  latestText: string;
  turnCount: number;
  failedCommands: number;
  failingTests: number;
  repeatedEditRegions: number;
  turnsWithoutProgress: number;
  consecutiveProgressTurns: number;
  sensitive: boolean;
  sensitiveMatches: string[];
  compactionCount: number;
  prefixTokensEstimate: number;
  lastPromptTokens?: number;
  cumulativeCostUsd: number;
  lastDurationMs?: number;
  millisecondsSinceLastCall?: number;
  toolCallHistoryModels?: ToolCallOrigin[];
}

export interface EngineInput {
  level: RoutingLevel;
  reason: "user" | "continuation" | "retry" | "direct" | "subtask";
  features: SessionFeatures;
  previous?: {
    provider: string;
    modelId: string;
    tier?: number;
    thinkingLevel?: string;
  };
  failed?: {
    provider: string;
    modelId: string;
    errorMessage?: string;
  };
  subtask?: {
    title: string;
    mode: SubtaskMode;
    targetPaths: string[];
  };
  policy: RouterPolicy;
}

export interface EngineSuggestion {
  provider: string;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  confidence: number;
  rationale: string;
  signals: string[];
}

export interface DecisionEngine {
  name: string;
  version: string;
  suggest(input: EngineInput): Promise<EngineSuggestion> | EngineSuggestion;
}

export interface CostEstimate {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  inputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWriteCostUsd: number;
  outputCostUsd: number;
  switchingOverheadUsd?: number;
  totalCostUsd: number;
  assumptions: string[];
}

export interface ActualUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  provider: string;
  modelId: string;
  stopReason?: string;
  durationMs?: number;
}

export interface CompatibilityGuardInfo {
  checked: boolean;
  compatible: boolean;
  applied: boolean;
  reason: string;
  blockedModel?: {
    provider: string;
    modelId: string;
  };
  fallbackModel?: {
    provider: string;
    modelId: string;
  };
}

export interface CandidateRejection {
  provider: string;
  modelId: string;
  tier: number;
  reasons: string[];
}

export interface DecisionTrace {
  schemaVersion: 1;
  decisionId: string;
  sessionId?: string;
  taskId?: string;
  routerVersion?: string;
  timestamp: string;
  level: RoutingLevel;
  engineName: string;
  engineVersion: string;
  policyVersion: string;
  requestReason: string;
  engineInputs: EngineInput;
  engineOutput: EngineSuggestion;
  mandatoryMinimumTier?: number;
  policyRuleFired: string;
  decisionRule: string;
  overrideReason: string | null;
  blockedReason?: string;
  violatedConstraints?: string[];
  rejectedCandidates?: CandidateRejection[];
  selected: {
    provider: string;
    modelId: string;
    thinkingLevel: ThinkingLevel;
  };
  previous?: EngineInput["previous"];
  subtask?: {
    title: string;
    mode: SubtaskMode;
    targetPaths: string[];
    specChars: number;
  };
  prefixTokens: number;
  estimatedCacheLossUsd: number;
  expectedSavingsUsd: number;
  expectedSavingsRatio: number;
  stayEstimate: CostEstimate;
  switchEstimate: CostEstimate;
  cacheState: {
    warm: boolean;
    state: CacheStateStatus;
    stayState: "initial" | "warm" | "expired" | "compacted";
    millisecondsSinceLastCall?: number;
    cacheLifetimeSeconds?: number;
    compactionSinceLastCall: boolean;
  };
  compatibilityGuard?: CompatibilityGuardInfo;
  actualUsage?: ActualUsage;
  taskOutcome?: string | null;
}
