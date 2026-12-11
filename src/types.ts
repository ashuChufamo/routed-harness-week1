export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type RoutingLevel = "session" | "subtask";

export type SubtaskMode = "explore" | "implement" | "verify";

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

export interface DecisionTrace {
  schemaVersion: 1;
  decisionId: string;
  sessionId?: string;
  timestamp: string;
  level: RoutingLevel;
  engineName: string;
  engineVersion: string;
  policyVersion: string;
  requestReason: string;
  engineInputs: EngineInput;
  engineOutput: EngineSuggestion;
  policyRuleFired: string;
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
  stayEstimate: CostEstimate;
  switchEstimate: CostEstimate;
  cacheState: {
    warm: boolean;
    millisecondsSinceLastCall?: number;
    cacheLifetimeSeconds?: number;
    compactionSinceLastCall: boolean;
  };
  actualUsage?: ActualUsage;
  taskOutcome?: string | null;
}
