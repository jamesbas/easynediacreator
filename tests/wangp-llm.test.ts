import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * Prompt rewrites on WanGP's own engine.
 *
 * The engine has no grammar, so what matters is that a reply is asked for as
 * `json_object`, repaired when a key loses its quotes, and retried once when it
 * is malformed. Its vision path labels each image with the text before it and
 * answers the text after the last one, so the request has to come last. And
 * loading it must first empty LM Studio, or two planning models meet on one card.
 *
 * Nothing here starts Python: `spawn` and `lms` are stubbed, and the server is
 * a `fetch` stub. `lib/config.ts` reads the environment once at module load, so
 * each case imports the client fresh.
 */

const child = vi.hoisted(() => {
  const spawns: { file: string; args: string[]; process: import("node:events").EventEmitter }[] = [];
  const lms: string[][] = [];
  const execFile = Object.assign(() => undefined, {
    [Symbol.for("nodejs.util.promisify.custom")]: async (_file: string, args: string[]) => {
      lms.push(args);
      return { stdout: "Unloaded", stderr: "" };
    },
  });
  return { spawns, lms, execFile, onSpawn: { current: () => {} } };
});
vi.mock("node:child_process", () => ({
  execFile: child.execFile,
  spawn: (file: string, args: string[]) => {
    const process = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, unref() {}, kill() {} });
    child.spawns.push({ file, args, process });
    child.onSpawn.current();
    return process;
  },
}));

type Chat = { model: string; response_format?: { type: string }; thinking_budget?: number; messages: { role: string; content: unknown }[] };

/** A WanGP install with nothing in it but the files the client checks for. */
function fakeWangpInstall() {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "wangp-app-"));
  fs.writeFileSync(path.join(app, "wgp.py"), "");
  fs.mkdirSync(path.join(app, "venv", "Scripts"), { recursive: true });
  fs.writeFileSync(path.join(app, "venv", "Scripts", "python.exe"), "");
  return app;
}

async function setup(options: { answers: { content: string; finish_reason?: string; status?: number }[]; loaded?: boolean; lmStudioLoaded?: string[]; lmStudioGate?: Promise<void> }) {
  vi.resetModules();
  child.spawns.length = 0;
  child.lms.length = 0;
  const app = fakeWangpInstall();
  vi.stubEnv("PROMPT_ENHANCER_ENGINE", "wangp");
  vi.stubEnv("WANGP_LLM_APP_DIR", app);
  vi.stubEnv("WANGP_LLM_LOG_PATH", path.join(app, "server.log"));
  vi.stubEnv("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1");

  let ready = options.loaded ?? true;
  child.onSpawn.current = () => { ready = true; };
  const chats: Chat[] = [];
  const answers = [...options.answers];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    if (pathname === "/api/v0/models") {
      await options.lmStudioGate;
      return Response.json({ data: (options.lmStudioLoaded ?? []).map((id) => ({ id, state: "loaded", type: "llm" })) });
    }
    if (pathname === "/health") {
      if (!ready) throw new TypeError("fetch failed");
      return Response.json({ state: "ready", model: "wangp/qwen4_35b_a3b", error: "", pid: 2_147_483_000, activity: null, last: null });
    }
    if (pathname === "/shutdown") {
      ready = false;
      return Response.json({ state: "stopping" });
    }
    if (pathname === "/v1/chat/completions") {
      chats.push(JSON.parse(String(init?.body)) as Chat);
      const answer = answers.shift() ?? { content: "" };
      if (answer.status) return Response.json({ error: { message: answer.content } }, { status: answer.status });
      return Response.json({ choices: [{ message: { content: answer.content }, finish_reason: answer.finish_reason ?? "stop" }] });
    }
    throw new Error(`Unexpected request ${url}`);
  }));
  const manager = await import("@/lib/services/wangp-llm");
  manager.resetWangpLlmForTests();
  manager.wangpLlmTiming.pollMs = 1;
  const client = await import("@/lib/prompt-enhancer/client");
  const { ensureWangpEngine } = await import("@/lib/prompt-enhancer/wangp-llm");
  return { ...client, chats, ensureWangpEngine, getWangpLlmHealth: manager.getWangpLlmHealth, setReady: (value: boolean) => { ready = value; } };
}

const options = {
  system: "Rewrite it.",
  user: "Prompt to rewrite:\na lighthouse",
  schema: z.object({ prompt: z.string().min(1) }),
  schemaName: "test",
  jsonSchema: {},
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("rewriting on WanGP's engine", () => {
  it("asks WanGP's model for a JSON object, with each picture after its label and the request last", async () => {
    const { completeJson, chats } = await setup({ answers: [{ content: '{"prompt":"a lighthouse at dusk"}' }] });

    const result = await completeJson({ ...options, images: [{ label: "Image 1 is the start frame.", dataUrl: "data:image/jpeg;base64,AAAA" }] });

    expect(result).toEqual({ ok: true, value: { prompt: "a lighthouse at dusk" }, model: "wangp/qwen4_35b_a3b" });
    expect(chats[0]).toMatchObject({ model: "wangp/qwen4_35b_a3b", response_format: { type: "json_object" }, thinking_budget: 0 });
    const content = chats[0].messages[1].content as { type: string; text?: string }[];
    expect(content.map((part) => part.type)).toEqual(["text", "image_url", "text"]);
    expect(content[0].text).toContain("start frame");
    expect(content[2].text).toBe(options.user);
  });

  it("repairs keys that lost their quotes without asking again", async () => {
    const { completeJson, chats } = await setup({ answers: [{ content: '```json\n{prompt: "a lighthouse at dusk",}\n```' }] });

    await expect(completeJson(options)).resolves.toMatchObject({ ok: true, value: { prompt: "a lighthouse at dusk" } });
    expect(chats).toHaveLength(1);
  });

  it("asks once more after a malformed reply, and only once", async () => {
    const recovered = await setup({ answers: [{ content: "Here is a better prompt." }, { content: '{"prompt":"a lighthouse at dusk"}' }] });
    await expect(recovered.completeJson(options)).resolves.toMatchObject({ ok: true });
    expect(recovered.chats).toHaveLength(2);

    const stubborn = await setup({ answers: [{ content: '{"wrong":1}' }, { content: '{"wrong":2}' }, { content: '{"prompt":"never asked"}' }] });
    await expect(stubborn.completeJson(options)).resolves.toMatchObject({ ok: false, reason: "schema_mismatch" });
    expect(stubborn.chats).toHaveLength(2);
  });

  it("restarts the engine once after a CUDA fault, which would otherwise break every later call", async () => {
    const cudaFault = { status: 500, content: "Generation failed: AcceleratorError: CUDA error: operation failed due to a previous error during capture" };
    const recovered = await setup({ answers: [cudaFault, { content: '{"prompt":"a lighthouse at dusk"}' }] });
    await expect(recovered.completeJson(options)).resolves.toMatchObject({ ok: true });
    expect(recovered.chats).toHaveLength(2);
    expect(child.spawns).toHaveLength(1);

    const stubborn = await setup({ answers: [cudaFault, cudaFault, { content: '{"prompt":"never asked"}' }] });
    await expect(stubborn.completeJson(options)).resolves.toMatchObject({ ok: false, reason: "request_failed", detail: expect.stringContaining("CUDA error") });
    expect(stubborn.chats).toHaveLength(2);
  });

  it("does not retry or close a reply the token limit cut short", async () => {
    const { completeJson, chats } = await setup({ answers: [{ content: '{"prompt":"a lighthouse', finish_reason: "length" }] });

    await expect(completeJson(options)).resolves.toMatchObject({ ok: false, reason: "unparseable_json", detail: expect.stringContaining("WANGP_LLM_MAX_TOKENS") });
    expect(chats).toHaveLength(1);
  });

  it("empties LM Studio, then starts the server with Qwen4's IQ4_XS build when nothing is loaded", async () => {
    const { completeJson } = await setup({ loaded: false, lmStudioLoaded: ["planner-27b"], answers: [{ content: '{"prompt":"a lighthouse at dusk"}' }] });

    await expect(completeJson(options)).resolves.toMatchObject({ ok: true });

    expect(child.lms).toEqual([["unload", "--all"]]);
    expect(child.spawns).toHaveLength(1);
    expect(child.spawns[0].file).toMatch(/venv[\\/]Scripts[\\/]python\.exe$/);
    const args = child.spawns[0].args;
    expect(args[1]).toMatch(/wangp_llm_server\.py$/);
    expect(args.slice(args.indexOf("--engine"), args.indexOf("--engine") + 2)).toEqual(["--engine", "qwen4_35b_a3b"]);
    expect(args.slice(args.indexOf("--quantization"), args.indexOf("--quantization") + 2)).toEqual(["--quantization", "gguf_iq4_xs"]);
  });

  it("reports a load as starting at once, and a later idle exit as stopped rather than failed", async () => {
    let release!: () => void;
    const env = await setup({ loaded: false, lmStudioGate: new Promise<void>((resolve) => { release = resolve; }), answers: [] });

    const loading = env.ensureWangpEngine();
    // Still emptying LM Studio: nothing spawned or answering yet.
    await expect(env.getWangpLlmHealth()).resolves.toMatchObject({ state: "starting" });
    release();
    await expect(loading).resolves.toMatchObject({ state: "ready" });

    env.setReady(false);
    child.spawns[0].process.emit("exit", 0, null);
    await expect(env.getWangpLlmHealth()).resolves.toMatchObject({ state: "stopped", error: "" });
  });

  it("is not configured, and never spawns, without a WanGP install", async () => {
    const { chats } = await setup({ loaded: false, answers: [] });
    vi.resetModules();
    vi.stubEnv("WANGP_LLM_APP_DIR", path.join(os.tmpdir(), "no-wangp-here"));
    const { completeJson, isPromptEnhancerConfigured } = await import("@/lib/prompt-enhancer/client");

    await expect(isPromptEnhancerConfigured()).resolves.toBe(false);
    await expect(completeJson(options)).resolves.toMatchObject({ ok: false, reason: "not_configured", detail: expect.stringContaining("WANGP_LLM_APP_DIR") });
    expect(child.spawns).toHaveLength(0);
    expect(chats).toHaveLength(0);
  });
});

describe("recovering JSON written without a grammar", () => {
  it("quotes bare keys and drops trailing commas but never touches strings", async () => {
    const { extractJson, repairJson } = await import("@/lib/prompt-enhancer/completion");

    expect(extractJson('{prompt: "keep: this, {as} is", tags: [true, null, 3,],}')).toEqual({ prompt: "keep: this, {as} is", tags: [true, null, 3] });
    expect(repairJson('{"prompt":"fine"}')).toBeUndefined();
  });

  it("closes a finished reply a bracket short only when asked", async () => {
    const { extractJson } = await import("@/lib/prompt-enhancer/completion");

    expect(extractJson('{"frames":[{"prompt":"a"}]')).toBeUndefined();
    expect(extractJson('{"frames":[{"prompt":"a"}]', { closeUnfinished: true })).toEqual({ frames: [{ prompt: "a" }] });
    expect(extractJson('{"frames":[{"prompt":"a', { closeUnfinished: true })).toBeUndefined();
  });
});
