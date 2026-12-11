#!/usr/bin/env node
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";

async function testMidrunSetModel() {
  const dispatchedModels = [];
  const core = createFauxCore({
    provider: "openai",
    models: [
      { id: "gpt-5.6-sol", name: "Sol", reasoning: true, cost: { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 } },
      { id: "gpt-5.6-luna", name: "Luna", reasoning: true, cost: { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 } },
    ],
  });

  core.setResponses([
    (_ctx, _opts, _state, model) => {
      dispatchedModels.push({ call: 1, provider: model.provider, modelId: model.id });
      return fauxAssistantMessage([fauxToolCall("bash", { command: "echo midrun-check" })], {
        stopReason: "toolUse",
      });
    },
    (_ctx, _opts, _state, model) => {
      dispatchedModels.push({ call: 2, provider: model.provider, modelId: model.id });
      return fauxAssistantMessage("Completed after tool call.");
    },
  ]);

  let switched = false;
  const resourceLoader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: getAgentDir(),
    noExtensions: true,
    extensionFactories: [
      (pi) => {
        pi.registerProvider("openai", {
          api: core.api,
          apiKey: "faux-key",
          models: core.models.map((m) => ({
            type: "chat",
            id: m.id,
            name: m.name,
            reasoning: true,
            input: ["text"],
            cost: m.cost,
            contextWindow: 128000,
            maxTokens: 8192,
          })),
          streamSimple: core.streamSimple,
        });

        pi.on("tool_execution_end", async (_event, ctx) => {
          if (!switched) {
            switched = true;
            const luna = ctx.modelRegistry.find("openai", "gpt-5.6-luna");
            if (luna) await pi.setModel(luna);
          }
        });
      },
    ],
  });
  await resourceLoader.reload();

  const modelRuntime = await ModelRuntime.create();
  const { session } = await createAgentSession({
    resourceLoader,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
  });

  try {
    await session.bindExtensions({});
    const sol = modelRuntime.getModel("openai", "gpt-5.6-sol");
    if (!sol) throw new Error("openai/gpt-5.6-sol not found");
    await session.setModel(sol);
    await session.prompt("Run a quick check command and report.");

    const assistantModels = session.messages
      .filter((m) => m.role === "assistant")
      .map((m) => `${m.provider}/${m.model}`);

    return {
      experiment: "pi.setModel() during tool_execution_end",
      piVersion: "1.8.0",
      dispatchedModels,
      assistantModels,
      switchedImmediatelyOnNextCall:
        dispatchedModels[0]?.modelId === "gpt-5.6-sol" && dispatchedModels[1]?.modelId === "gpt-5.6-luna",
    };
  } finally {
    session.dispose();
  }
}

async function testExtensionVirtualModel() {
  const traceDir = resolve(process.cwd(), "traces/.smoke-tmp");
  mkdirSync(traceDir, { recursive: true });
  const decisionsFile = resolve(traceDir, "decisions.jsonl");
  rmSync(decisionsFile, { force: true });
  process.env.ROUTED_HARNESS_TRACE_DIR = traceDir;

  const dispatched = [];
  const openaiCore = createFauxCore({
    provider: "openai",
    models: [
      { id: "gpt-5.6-sol", name: "Sol", reasoning: true, cost: { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 } },
      { id: "gpt-5.6-luna", name: "Luna", reasoning: true, cost: { input: 0.2, output: 1.2, cacheRead: 0.02, cacheWrite: 0.25 } },
    ],
  });
  const anthropicCore = createFauxCore({
    provider: "anthropic",
    models: [
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5", reasoning: true, cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } },
    ],
  });

  openaiCore.setResponses([
    (_ctx, _opts, _state, model) => {
      dispatched.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage([fauxToolCall("bash", { command: "echo routine" })], { stopReason: "toolUse" });
    },
    (_ctx, _opts, _state, model) => {
      dispatched.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage("Routine edit finished.");
    },
  ]);
  anthropicCore.setResponses([
    (_ctx, _opts, _state, model) => {
      dispatched.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage("Sensitive payments/auth check completed.");
    },
  ]);

  const notifications = [];
  const resourceLoader = new DefaultResourceLoader({
    cwd: process.cwd(),
    agentDir: getAgentDir(),
    noExtensions: true,
    additionalExtensionPaths: [resolve(process.cwd(), "src/index.ts")],
    extensionFactories: [
      (pi) => {
        pi.registerProvider("openai", {
          api: openaiCore.api,
          apiKey: "faux-openai",
          models: openaiCore.models.map((m) => ({
            type: "chat",
            id: m.id,
            name: m.name,
            reasoning: true,
            input: ["text"],
            cost: m.cost,
            contextWindow: 128000,
            maxTokens: 8192,
          })),
          streamSimple: openaiCore.streamSimple,
        });
        pi.registerProvider("anthropic", {
          api: anthropicCore.api,
          apiKey: "faux-anthropic",
          models: anthropicCore.models.map((m) => ({
            type: "chat",
            id: m.id,
            name: m.name,
            reasoning: true,
            input: ["text"],
            cost: m.cost,
            contextWindow: 200000,
            maxTokens: 8192,
          })),
          streamSimple: anthropicCore.streamSimple,
        });
      },
    ],
  });
  await resourceLoader.reload();

  const modelRuntime = await ModelRuntime.create();
  const { session } = await createAgentSession({
    resourceLoader,
    modelRuntime,
    sessionManager: SessionManager.inMemory(),
  });

  try {
    await session.bindExtensions({
      uiContext: {
        notify: (msg, type) => notifications.push({ type, msg }),
        setStatus: () => {},
        setWorkingMessage: () => {},
        setWorkingVisible: () => {},
        setWorkingIndicator: () => {},
        setHiddenThinkingLabel: () => {},
        setWidget: () => {},
        setFooter: () => {},
        setHeader: () => {},
        setTitle: () => {},
        getToolsExpanded: () => false,
        setToolsExpanded: () => {},
      },
    });
    const virtualAuto = modelRuntime.getModel("router", "auto");
    if (!virtualAuto) throw new Error("router/auto virtual model not registered");
    await session.setModel(virtualAuto);

    await session.prompt("Rename a UI button label.");
    await session.prompt("Fix signature verification in src/payments/auth.ts.");

    const smokeOut = resolve(process.cwd(), "traces/smoke-extension.jsonl");
    writeFileSync(smokeOut, readFileSync(decisionsFile, "utf8"), "utf8");
    const receiptFile = resolve(traceDir, "receipt.txt");
    const receiptWritten = readFileSync(receiptFile, "utf8").trim();
    if (!receiptWritten.includes("Routed receipt:")) {
      throw new Error("Expected receipt.txt to be written on agent_settled");
    }
    rmSync(traceDir, { recursive: true, force: true });

    return {
      dispatched,
      notificationsCount: notifications.length,
      lastReceipt: notifications.at(-1)?.msg,
      decisionsFile: smokeOut,
    };
  } finally {
    session.dispose();
  }
}

async function main() {
  const midrun = await testMidrunSetModel();
  const ext = await testExtensionVirtualModel();
  const report = { timestamp: new Date().toISOString(), midrun, ext };
  writeFileSync(resolve(process.cwd(), "traces/midrun-experiment.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  if (!midrun.switchedImmediatelyOnNextCall) {
    throw new Error("Expected pi.setModel() during tool_execution_end to switch on the very next LLM call");
  }
  if (ext.dispatched[0] !== "openai/gpt-5.6-luna" || ext.dispatched.at(-1) !== "anthropic/claude-sonnet-5-5") {
    throw new Error(`Unexpected virtual model dispatch sequence: ${JSON.stringify(ext.dispatched)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
