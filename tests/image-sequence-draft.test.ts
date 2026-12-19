import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";

const runtimeControl = vi.hoisted(() => ({ sharedGpu: false }));
// Never let a test reach the real `lms` CLI.
vi.mock("@/lib/services/llm-runtime", () => ({ isRuntimeControlEnabled: () => runtimeControl.sharedGpu, releaseGpuForGeneration: async () => [] }));

type ChatBody = { messages: Array<{ role: string; content: unknown }>; response_format?: { type: string; json_schema?: { schema: Record<string, unknown> } } };
const concept = "Show four images of a dark blue coupe pulling up to a stop sign, from the same roadside camera angle.";
const stopSign = [
  "A dark blue coupe far down a suburban street, a red stop sign in the right foreground, roadside camera at bumper height, late afternoon light.",
  "A dark blue coupe midway down the same suburban block, approaching the intersection, red stop sign in the right foreground, roadside camera at bumper height, late afternoon light.",
  "A dark blue coupe slowing just short of the white stop line, red stop sign in the right foreground, roadside camera at bumper height, late afternoon light.",
  "A dark blue coupe fully stopped immediately before the white stop line, red stop sign in the right foreground, roadside camera at bumper height, late afternoon light.",
];

async function setup(options: { answer?: (body: ChatBody) => unknown; chat?: (body: ChatBody) => Promise<Response>; env?: Record<string, string> } = {}) {
  vi.resetModules();
  vi.stubEnv("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1");
  vi.stubEnv("LM_STUDIO_MODEL", "");
  for (const [key, value] of Object.entries(options.env ?? {})) vi.stubEnv(key, value);
  const bodies: ChatBody[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/v0/models")) return Response.json({ data: [{ id: "local-planner", state: "loaded", type: "llm" }] });
    const body = JSON.parse(String(init?.body)) as ChatBody;
    bodies.push(body);
    if (options.chat) return options.chat(body);
    return Response.json({ choices: [{ message: { content: JSON.stringify(options.answer ? options.answer(body) : { frames: stopSign.map((prompt) => ({ prompt })) }) } }] });
  }));
  const planner = await import("@/lib/prompt-enhancer/image-sequence");
  const registry = await import("@/lib/runtime/job-registry");
  const runner = await import("@/lib/services/job-runner");
  const { clearModelCache } = await import("@/lib/runtime/model-cache");
  const { setWanGpClientForTests } = await import("@/lib/wan-gp");
  const { FakeWanGpClient } = await import("@/lib/wan-gp/fake-client");
  const { resetResponseFormatNegotiation } = await import("@/lib/prompt-enhancer/lm-studio");
  const { resetRateLimitsForTests } = await import("@/lib/security/rate-limit");
  registry.resetJobsForTests();
  runner.resetJobRunnerForTests();
  clearModelCache();
  resetResponseFormatNegotiation();
  resetRateLimitsForTests();
  const client = new FakeWanGpClient();
  setWanGpClientForTests(client);
  const draft = (request: Record<string, unknown> = {}) => planner.draftImageSequence(planner.imageSequenceDraftRequestSchema.parse({ concept, imageCount: 4, modelKey: "qwen-image", ...request }));
  return { planner, registry, runner, client, bodies, draft };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); runtimeControl.sharedGpu = false; });

describe("image sequence drafting", () => {
  it("drafts the stop-sign example as four ordered prompts in one constrained completion, queueing nothing", async () => {
    const { draft, bodies, registry } = await setup();
    const result = await draft();
    expect(result).toEqual({ prompts: stopSign, modelKey: "qwen-image", family: "qwen", model: "local-planner" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].response_format?.json_schema?.schema).toMatchObject({ properties: { frames: { minItems: 4, maxItems: 4 } } });
    const system = String(bodies[0].messages[0].content);
    expect(system).toContain("Repeat the stable details in every prompt");
    expect(system).toContain("trigger words");
    expect(system).toContain("Qwen-Image");
    expect(String(bodies[0].messages[1].content)).toContain(concept);
    expect(registry.listJobs()).toHaveLength(0);
  });

  it("writes FLUX and Krea exclusions into the prompt and Fibo frames as validated scene JSON", async () => {
    const krea = await setup();
    await krea.draft({ modelKey: "krea-2" });
    expect(String(krea.bodies[0].messages[0].content)).toContain("discards a negative prompt");
    const caption = (index: number) => ({ short_description: `Coupe position ${index}.`, lighting: { conditions: "late afternoon" } });
    const fibo = await setup({ answer: () => ({ frames: [1, 2].map(caption) }) });
    const result = await fibo.draft({ modelKey: "fibo2", imageCount: 2 });
    expect(result.prompts.map((prompt) => JSON.parse(prompt))).toEqual([caption(1), caption(2)]);
    expect(String(fibo.bodies[0].messages[0].content)).toContain("VGL");
  });

  it("asks for a redraft when the model returns the wrong count, malformed JSON or duplicate frames", async () => {
    const short = await setup({ answer: () => ({ frames: stopSign.slice(0, 3).map((prompt) => ({ prompt })) }) });
    await expect(short.draft()).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/exactly 4 usable prompts.*Draft again/) });
    const malformed = await setup({ chat: async () => Response.json({ choices: [{ message: { content: "Here are your frames!" } }] }) });
    await expect(malformed.draft()).rejects.toMatchObject({ status: 502, message: expect.stringContaining("Draft again") });
    const duplicate = await setup({ answer: () => ({ frames: [stopSign[0], stopSign[0], stopSign[2], stopSign[3]].map((prompt) => ({ prompt })) }) });
    await expect(duplicate.draft()).rejects.toThrow(/Frame 2 repeats frame 1.*Draft again/);
  });

  it("lets the planner pick a saved location's viewpoint per frame and leads each prose frame with that viewpoint's text", async () => {
    const env = await setup({ answer: () => ({ frames: [
      { prompt: "A woman sits on the bed reading.", viewpoint: "Wide left", fills: { "focal point": "" } },
      { prompt: "Her hand rests on the open book.", viewpoint: "Close center", fills: { "focal point": "the open book" } },
    ] }) });
    const storage = await import("@/lib/locations/storage");
    const location = await storage.createLocation({ name: "Bedroom", description: "[DEBedr3f] The bedroom has muted blue-gray walls." });
    await storage.updateLocation(location.id, { viewpoints: [
      { label: "Wide left", framing: "Wide three-quarter shot from the left foot corner.", detail: "The beige bench sits at the foot of the bed." },
      { label: "Close center", framing: "Tight overhead close-up centered directly above {focal point}.", detail: "A narrow border of bedding." },
    ] });
    try {
      const result = await env.draft({ imageCount: 2, locationId: location.id });
      expect(result.prompts).toEqual([
        "Wide three-quarter shot from the left foot corner. [DEBedr3f] The bedroom has muted blue-gray walls. The beige bench sits at the foot of the bed. A woman sits on the bed reading.",
        "Tight overhead close-up centered directly above the open book. [DEBedr3f] The bedroom has muted blue-gray walls. A narrow border of bedding. Her hand rests on the open book.",
      ]);
      expect(result.viewpoints).toEqual(["Wide left", "Close center"]);
      expect(env.bodies[0].response_format?.json_schema?.schema).toMatchObject({ properties: { frames: { items: { properties: { viewpoint: { enum: ["Wide left", "Close center"] }, fills: { properties: { "focal point": { type: "string" } } } } } } } });
      const system = String(env.bodies[0].messages[0].content);
      expect(system).toContain("- Close center: Tight overhead close-up");
      expect(system).toContain("placed in front of your prompt automatically");
      await expect(env.draft({ imageCount: 2, locationId: crypto.randomUUID() })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("no longer saved") });
    } finally {
      await storage.removeLocation(location.id);
    }
  });

  it("explains an unconfigured, unreachable or timed-out LM Studio", async () => {
    const unconfigured = await setup({ env: { LM_STUDIO_BASE_URL: "" } });
    await expect(unconfigured.draft()).rejects.toMatchObject({ status: 501, message: expect.stringContaining("needs LM Studio") });
    const unreachable = await setup({ chat: async () => { throw new TypeError("fetch failed"); } });
    await expect(unreachable.draft()).rejects.toThrow(/could not be reached/);
    const slow = await setup({ chat: async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); } });
    await expect(slow.draft()).rejects.toThrow(/did not finish the draft in time/);
  });

  it("rejects unavailable models, incompatible references and counts beyond the queue", async () => {
    const env = await setup({ env: { MAX_QUEUED_JOBS: "3" } });
    await expect(env.draft({ imageCount: 3, modelKey: "missing" })).rejects.toMatchObject({ status: 409 });
    const { storeImageUpload } = await import("@/lib/uploads/storage");
    const buffer = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#000" } }).png().toBuffer();
    const upload = await storeImageUpload(buffer, { mime: "image/png", extension: "png", width: 16, height: 16 });
    await expect(env.draft({ imageCount: 3, modelKey: "krea-2", referenceUploadIds: [upload.id] })).rejects.toThrow(/does not accept reference images/);
    await expect(env.draft()).rejects.toMatchObject({ status: 400, message: expect.stringContaining("at most 3 images") });
    expect(env.bodies).toHaveLength(0);
  });
});

describe("drafting on a shared GPU", () => {
  it("refuses to draft while the GPU is busy", async () => {
    runtimeControl.sharedGpu = true;
    const env = await setup();
    let release!: () => void;
    const mask = env.runner.runMaskGpuTask(() => new Promise<void>((resolve) => { release = resolve; }));
    await expect(env.draft()).rejects.toBeInstanceOf(env.runner.GpuBusyError);
    release();
    await mask;
    await expect(env.draft()).resolves.toMatchObject({ prompts: stopSign });
  });

  it("holds renders and defers enhancements until the draft releases the GPU", async () => {
    runtimeControl.sharedGpu = true;
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    const env = await setup({ chat: async () => { await answered; return Response.json({ choices: [{ message: { content: JSON.stringify({ frames: stopSign.map((prompt) => ({ prompt })) }) } }] }); } });
    const drafting = env.draft();
    await vi.waitFor(() => expect(env.bodies).toHaveLength(1));
    const { createImage } = await import("@/lib/services/image-create-service");
    const job = await createImage({ prompt: "Waits for the draft", negativePrompt: "", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {} });
    const enhancement = vi.fn(async () => "enhanced");
    const enhancing = env.runner.trackPromptEnhancement(enhancement);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(enhancement).not.toHaveBeenCalled();
    expect(env.client.getLastSubmissionForTests()).toBeUndefined();
    expect(env.registry.getJob(job.id)?.statusMessage).toBe("Waiting for GPU");
    answer();
    await drafting;
    await expect(enhancing).resolves.toBe("enhanced");
    await vi.waitFor(() => expect(env.client.getLastSubmissionForTests()?.settings.prompt).toBe("Waits for the draft"));
  });

  it("does not let a draft start while an enhancement is running", async () => {
    runtimeControl.sharedGpu = true;
    const env = await setup();
    let finish!: () => void;
    const enhancing = env.runner.trackPromptEnhancement(() => new Promise<void>((resolve) => { finish = resolve; }));
    await expect(env.draft()).rejects.toBeInstanceOf(env.runner.GpuBusyError);
    finish();
    await enhancing;
  });

  it("holds renders while a rewrite on WanGP's engine runs, and refuses one during a render", async () => {
    const env = await setup();
    let finish!: () => void;
    const enhancing = env.runner.trackPromptEnhancement(() => new Promise<void>((resolve) => { finish = resolve; }), { holdGpu: true });
    const { createImage } = await import("@/lib/services/image-create-service");
    await createImage({ prompt: "Waits for the rewrite", negativePrompt: "", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {} });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.client.getLastSubmissionForTests()).toBeUndefined();
    finish();
    await enhancing;
    await vi.waitFor(() => expect(env.client.getLastSubmissionForTests()?.settings.prompt).toBe("Waits for the rewrite"));
    await expect(env.runner.trackPromptEnhancement(async () => "late", { holdGpu: true })).rejects.toBeInstanceOf(env.runner.GpuBusyError);
  });
});

describe("image sequence draft route", () => {
  it("shares the enhancer's rate-limit budget", async () => {
    await setup();
    const { POST } = await import("@/app/api/prompt/image-sequence/route");
    const { checkRateLimit, PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS } = await import("@/lib/security/rate-limit");
    for (let index = 0; index < PROMPT_RATE_LIMIT; index += 1) checkRateLimit("enhance:local", PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS);
    const response = await POST(new Request("http://localhost/api/prompt/image-sequence", { method: "POST", body: JSON.stringify({ concept, imageCount: 4, modelKey: "qwen-image" }) }));
    expect(response.status).toBe(429);
  });

  it("returns 400 for a blank concept and 501 when LM Studio is not configured", async () => {
    await setup({ env: { LM_STUDIO_BASE_URL: "" } });
    const { POST } = await import("@/app/api/prompt/image-sequence/route");
    const post = (body: unknown) => POST(new Request("http://localhost/api/prompt/image-sequence", { method: "POST", body: JSON.stringify(body) }));
    expect((await post({ concept: "  ", imageCount: 4, modelKey: "qwen-image" })).status).toBe(400);
    expect((await post({ concept, imageCount: 4, modelKey: "qwen-image" })).status).toBe(501);
  });
});
