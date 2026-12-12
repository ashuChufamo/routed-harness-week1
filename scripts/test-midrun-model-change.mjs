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
    provider: "google",
    models: [
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", reasoning: true, cost: { input: 1.5, output: 9, cacheRead: 0.15, cacheWrite: 0 } },
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite", reasoning: true, cost: { input: 0.25, output: 1.5, cacheRead: 0.025, cacheWrite: 0 } },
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
        pi.registerProvider("google", {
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
            const lite = ctx.modelRegistry.find("google", "gemini-3.1-flash-lite");
            if (lite) await pi.setModel(lite);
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
    const strong = modelRuntime.getModel("google", "gemini-3.5-flash");
    if (!strong) throw new Error("google/gemini-3.5-flash not found");
    await session.setModel(strong);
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
        dispatchedModels[0]?.modelId === "gemini-3.5-flash" &&
        dispatchedModels[1]?.modelId === "gemini-3.1-flash-lite",
    };
  } finally {
    session.dispose();
  }
}

async function testExtensionVirtualModel() {
  const traceDir = resolve(process.cwd(), "smoke-artifacts/.smoke-tmp");
  mkdirSync(traceDir, { recursive: true });
  const decisionsFile = resolve(traceDir, "decisions.jsonl");
  rmSync(decisionsFile, { force: true });
  process.env.ROUTED_HARNESS_TRACE_DIR = traceDir;

  const dispatched = [];
  const googleCore = createFauxCore({
    provider: "google",
    models: [
      { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", reasoning: true, cost: { input: 1.5, output: 9, cacheRead: 0.15, cacheWrite: 0 } },
      { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", reasoning: true, cost: { input: 0.75, output: 3.75, cacheRead: 0.075, cacheWrite: 0 } },
      { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite", reasoning: true, cost: { input: 0.25, output: 1.5, cacheRead: 0.025, cacheWrite: 0 } },
    ],
  });
  const openrouterCore = createFauxCore({
    provider: "openrouter",
    models: [
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "Nemotron 550B Free", reasoning: true, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    ],
  });

  googleCore.setResponses([
    (_ctx, _opts, _state, model) => {
      dispatched.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage([fauxToolCall("bash", { command: "echo routine" })], { stopReason: "toolUse" });
    },
    (_ctx, _opts, _state, model) => {
      dispatched.push(`${model.provider}/${model.id}`);
      return fauxAssistantMessage("Routine edit finished.");
    },
  ]);
  openrouterCore.setResponses([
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
        pi.registerProvider("google", {
          api: googleCore.api,
          apiKey: "faux-google",
          models: googleCore.models.map((m) => ({
            type: "chat",
            id: m.id,
            name: m.name,
            reasoning: true,
            input: ["text"],
            cost: m.cost,
            contextWindow: 128000,
            maxTokens: 8192,
          })),
          streamSimple: googleCore.streamSimple,
        });
        pi.registerProvider("openrouter", {
          api: openrouterCore.api,
          apiKey: "faux-openrouter",
          models: openrouterCore.models.map((m) => ({
            type: "chat",
            id: m.id,
            name: m.name,
            reasoning: true,
            input: ["text"],
            cost: m.cost,
            contextWindow: 200000,
            maxTokens: 8192,
          })),
          streamSimple: openrouterCore.streamSimple,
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

    const smokeOut = resolve(process.cwd(), "smoke-artifacts/smoke-extension.jsonl");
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
  writeFileSync(resolve(process.cwd(), "smoke-artifacts/midrun-experiment.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  if (!midrun.switchedImmediatelyOnNextCall) {
    throw new Error("Expected pi.setModel() during tool_execution_end to switch on the very next LLM call");
  }
  if (
    ext.dispatched[0] !== "google/gemini-3.1-flash-lite" ||
    ext.dispatched.at(-1) !== "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"
  ) {
    throw new Error(`Unexpected virtual model dispatch sequence: ${JSON.stringify(ext.dispatched)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
