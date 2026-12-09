import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WanGpJobSnapshot } from "@/lib/wan-gp/client";

/**
 * Sequence approval and the runner's ordering rules, against a scripted WanGP.
 * Modules are reloaded per test so `MAX_ACTIVE_GENERATION_JOBS=2` reaches the
 * frozen config; runtime state lives on globalThis and is reset explicitly.
 */
const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), "easy-media-sequence-"));

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv("MAX_ACTIVE_GENERATION_JOBS", "2");
  vi.stubEnv("LM_STUDIO_BASE_URL", "");
  vi.stubEnv("WANGP_OUTPUT_ROOT", outputRoot);
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  const { config } = await import("@/lib/config");
  const { FakeWanGpClient } = await import("@/lib/wan-gp/fake-client");
  const { WanGpToolError } = await import("@/lib/wan-gp/client");
  const registry = await import("@/lib/runtime/job-registry");
  const runner = await import("@/lib/services/job-runner");
  const sequence = await import("@/lib/services/image-sequence-service");
  const { createImage } = await import("@/lib/services/image-create-service");
  const { clearModelCache } = await import("@/lib/runtime/model-cache");
  const { resetOutputsForTests } = await import("@/lib/runtime/output-registry");
  const { setWanGpClientForTests } = await import("@/lib/wan-gp");
  const uploads = await import("@/lib/uploads/storage");

  class ScriptedClient extends FakeWanGpClient {
    readonly log: string[] = [];
    readonly sent: Array<{ modelType: string; settings: Record<string, unknown> }> = [];
    readonly cancelledIds = new Set<string>();
    private readonly scripted = new Map<string, { prompt: string; polls: number }>();
    failPrompt?: string;
    rejectPrompt?: string;
    lostPrompt?: string;
    outputCount = 1;
    hold?: Promise<void>;
    override async generate(modelType: string, settings: Record<string, unknown>) {
      const prompt = String(settings.prompt);
      if (this.hold) await this.hold;
      if (prompt === this.lostPrompt) throw new Error("socket hang up");
      if (prompt === this.rejectPrompt) throw new WanGpToolError("WanGP tool wangp_generate failed: invalid settings");
      const jobId = crypto.randomUUID();
      this.sent.push({ modelType, settings: structuredClone(settings) });
      this.scripted.set(jobId, { prompt, polls: 0 });
      this.log.push(`start:${prompt}`);
      return { jobId };
    }
    override async getJob(jobId: string) {
      const snapshot = (value: WanGpJobSnapshot) => ({ createdAt: 0, modelType: "", settings: {}, ...value });
      const job = this.scripted.get(jobId)!;
      if (this.cancelledIds.has(jobId)) return snapshot({ id: jobId, status: "cancelled" });
      job.polls += 1;
      if (job.polls < 2) return snapshot({ id: jobId, status: "running", progressPercent: 50 });
      this.log.push(`end:${job.prompt}`);
      if (job.prompt === this.failPrompt) return snapshot({ id: jobId, status: "failed", error: "Out of memory" });
      const outputPaths = Array.from({ length: this.outputCount }, (_, index) => path.join(config.WANGP_OUTPUT_ROOT, `${jobId}-${index}.png`));
      for (const outputPath of outputPaths) fs.writeFileSync(outputPath, "fixture");
      return snapshot({ id: jobId, status: "completed", outputPaths });
    }
    override async cancelJob(jobId: string) { this.cancelledIds.add(jobId); }
  }

  registry.resetJobsForTests();
  runner.resetJobRunnerForTests();
  sequence.resetSequenceReceiptsForTests();
  resetOutputsForTests();
  uploads.resetUploadsForTests();
  clearModelCache();
  const client = new ScriptedClient();
  setWanGpClientForTests(client);
  return { config, client, registry, runner, sequence, createImage, uploads, FakeWanGpClient, setWanGpClientForTests };
}

type Loaded = Awaited<ReturnType<typeof load>>;
const terminal = ["completed", "failed", "cancelled"];
async function until(predicate: () => boolean, timeout = 8000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
const frames = ["The dark blue coupe is far down the street, the stop sign in the foreground.", "The dark blue coupe is midway down the block, approaching the intersection.", "The dark blue coupe slows just short of the stop line.", "The dark blue coupe is fully stopped immediately before the stop line."];
const settings = { negativePrompt: "blurry", modelKey: "qwen-image", resolution: "1344x768", steps: 30, guidanceScale: 4, loras: [{ name: "editorial-style.safetensors", strength: 0.65 }, { name: "product-photo.sft", strength: 1.1 }], advanced: {} };
function approval(prompts = frames, overrides: Record<string, unknown> = {}) {
  return { submissionId: crypto.randomUUID(), settings: { ...settings, ...overrides }, prompts };
}
function allDone(env: Loaded, ids: string[]) { return () => ids.every((id) => terminal.includes(env.registry.getJob(id)?.status ?? "")); }

beforeEach(() => { vi.useRealTimers(); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("image sequence approval", () => {
  it("queues one ordered single-image job per approved prompt, with identical settings and an edited frame intact", async () => {
    const env = await load();
    const edited = [...frames];
    edited[2] = "EDITED: the dark blue coupe brakes hard, nose dipping, just short of the stop line.";
    const receipt = await env.sequence.createImageSequence(approval(edited, { loraPresetId: "fixture-qwen-lightning", seed: 42 }));
    expect(receipt.jobIds).toHaveLength(4);
    await until(allDone(env, receipt.jobIds));
    expect(env.client.sent.map((submission) => submission.settings.prompt)).toEqual(edited);
    for (const submission of env.client.sent) {
      expect(submission.modelType).toBe("qwen_image_fixture");
      expect(submission.settings).toMatchObject({ activated_loras: ["Qwen-Lightning-4steps.safetensors", "editorial-style.safetensors", "product-photo.sft"], loras_multipliers: "1 0.65 1.1", num_inference_steps: 4, guidance_scale: 1, resolution: "1344x768", seed: 42, count: 1 });
    }
    const jobs = receipt.jobIds.map((id) => env.registry.getJob(id)!);
    expect(jobs.map((job) => job.batch)).toEqual([1, 2, 3, 4].map((index) => ({ id: receipt.batchId, index, total: 4 })));
    expect(jobs.every((job) => job.status === "completed" && job.requestSnapshot.workflowType === "image-create" && job.requestSnapshot.request.count === 1)).toBe(true);
  }, 15000);

  it("accepts more frames than Single image's four-output limit and leaves a blank seed to WanGP", async () => {
    const env = await load();
    const six = Array.from({ length: 6 }, (_, index) => `Frame ${index + 1}: the coupe at position ${index + 1} along the block.`);
    const receipt = await env.sequence.createImageSequence(approval(six));
    await until(allDone(env, receipt.jobIds), 15000);
    expect(env.client.sent).toHaveLength(6);
    expect(env.client.sent.every((submission) => !("seed" in submission.settings))).toBe(true);
  }, 20000);

  it("pins the output count to one where a model inherits a larger default", async () => {
    const env = await load();
    const original = env.client.getDefaultSettings.bind(env.client);
    env.client.getDefaultSettings = async (modelType: string) => ({ ...await original(modelType), count: 3 });
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 2)));
    await until(allDone(env, receipt.jobIds));
    expect(env.client.sent.map((submission) => submission.settings.count)).toEqual([1, 1]);
  });

  it("sends Fibo structured prompts with and without references, revalidating edited JSON", async () => {
    const env = await load();
    const scene = (text: string) => JSON.stringify({ short_description: text, lighting: { conditions: "overcast" } }, null, 2);
    const fibo = { modelKey: "fibo2", negativePrompt: "", steps: 50, guidanceScale: 5, loras: [], advanced: {} };
    const plain = await env.sequence.createImageSequence({ submissionId: crypto.randomUUID(), settings: fibo, prompts: [scene("Coupe far away."), scene("Coupe at the line.")] });
    await until(allDone(env, plain.jobIds));
    expect(env.client.sent.map((submission) => submission.settings.prompt)).toEqual([JSON.stringify(JSON.parse(scene("Coupe far away."))), JSON.stringify(JSON.parse(scene("Coupe at the line.")))]);
    expect(env.client.sent.every((submission) => submission.settings.batch_size === 1)).toBe(true);

    const buffer = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#123456" } }).png().toBuffer();
    const reference = await env.uploads.storeImageUpload(buffer, { mime: "image/png", extension: "png", width: 32, height: 32 });
    const withReference = { ...fibo, referenceUploadIds: [reference.id] };
    // A scene caption is the wrong shape once references condition the render.
    await expect(env.sequence.createImageSequence({ submissionId: crypto.randomUUID(), settings: withReference, prompts: [scene("A"), scene("B")] })).rejects.toThrow(/Frame 1 does not match the Fibo reference caption/);
    const edit = (text: string) => JSON.stringify({ structured_caption: { short_description: text }, edit_instruction: `Place <image_1> ${text}` });
    const referenced = await env.sequence.createImageSequence({ submissionId: crypto.randomUUID(), settings: withReference, prompts: [edit("far away."), edit("at the line.")] });
    await until(allDone(env, referenced.jobIds));
    expect(env.client.sent.slice(-2).every((submission) => (submission.settings.image_refs as string[])[0] === reference.path)).toBe(true);
  }, 15000);

  it("rejects the whole set when any frame is invalid, naming the frame, and queues nothing", async () => {
    const env = await load();
    await expect(env.sequence.createImageSequence(approval([frames[0], "  ", frames[2]]))).rejects.toThrow("Frame 2 is blank.");
    await expect(env.sequence.createImageSequence(approval([frames[0], `  ${frames[0].toUpperCase()} `]))).rejects.toThrow(/Frame 2 repeats frame 1/);
    await expect(env.sequence.createImageSequence(approval([frames[0], "x".repeat(4001)]))).rejects.toThrow(/Frame 2 is longer than 4000/);
    await expect(env.sequence.createImageSequence(approval(frames, { loras: [{ name: "missing.safetensors", strength: 1 }] }))).rejects.toThrow(/LoRA 'missing.safetensors' is not available/);
    await expect(env.sequence.createImageSequence(approval(frames, { modelKey: "not-a-model" }))).rejects.toThrow(/not available/);
    await expect(env.sequence.createImageSequence(approval(frames, { referenceUploadIds: [crypto.randomUUID()] }))).rejects.toThrow(/reference image could not be found/);
    expect(env.registry.listJobs()).toHaveLength(0);
  });

  it("returns the original receipt for a replayed approval, rejects a reused ID with changed content, and never duplicates concurrent approvals", async () => {
    const env = await load();
    const request = approval(frames.slice(0, 3));
    const [first, concurrent] = await Promise.all([env.sequence.createImageSequence(request), env.sequence.createImageSequence(request)]);
    expect(concurrent.batchId).toBe(first.batchId);
    expect(concurrent.jobIds).toEqual(first.jobIds);
    const replay = await env.sequence.createImageSequence(structuredClone(request));
    expect(replay).toMatchObject({ batchId: first.batchId, jobIds: first.jobIds, replayed: true });
    await expect(env.sequence.createImageSequence({ ...request, prompts: [...request.prompts].reverse() })).rejects.toBeInstanceOf(env.sequence.SequenceConflictError);
    expect(env.registry.listJobs()).toHaveLength(3);
  });

  it("refuses a sequence the queue cannot hold without creating any job", async () => {
    const env = await load({ MAX_QUEUED_JOBS: "4" });
    let release!: () => void;
    const mask = env.runner.runMaskGpuTask(() => new Promise<void>((resolve) => { release = resolve; }));
    await env.createImage({ prompt: "Unrelated one", negativePrompt: "", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {} });
    await env.createImage({ prompt: "Unrelated two", negativePrompt: "", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {} });
    const request = approval(frames.slice(0, 3));
    await expect(env.sequence.createImageSequence(request)).rejects.toThrow(/room for 2 more jobs, but this sequence needs 3. No jobs were created/);
    expect(env.registry.listJobs()).toHaveLength(2);
    // Cancelled entries stop holding queue places.
    await env.runner.cancelRuntimeJob(env.registry.listJobs()[0].id);
    const receipt = await env.sequence.createImageSequence(request);
    expect(receipt.jobIds).toHaveLength(3);
    release();
    await mask;
  });
});

describe("sequence rendering order", () => {
  it("renders frames strictly in order while unrelated work uses the second slot", async () => {
    const env = await load();
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 3)));
    const other = await env.createImage({ prompt: "Unrelated lighthouse", negativePrompt: "", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {} });
    await until(allDone(env, [...receipt.jobIds, other.id]));
    const log = env.client.log;
    const at = (entry: string) => log.indexOf(entry);
    expect(at(`start:${frames[1]}`)).toBeGreaterThan(at(`end:${frames[0]}`));
    expect(at(`start:${frames[2]}`)).toBeGreaterThan(at(`end:${frames[1]}`));
    expect(at("start:Unrelated lighthouse")).toBeLessThan(at(`end:${frames[0]}`));
  }, 15000);

  it("continues after a confirmed frame failure and retries only that frame", async () => {
    const env = await load();
    env.client.failPrompt = frames[1];
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 3)));
    await until(allDone(env, receipt.jobIds));
    expect(receipt.jobIds.map((id) => env.registry.getJob(id)?.status)).toEqual(["completed", "failed", "completed"]);
    env.client.failPrompt = undefined;
    env.runner.retryRuntimeJob(receipt.jobIds[1]);
    await until(allDone(env, receipt.jobIds));
    expect(env.registry.getJob(receipt.jobIds[1])?.status).toBe("completed");
    expect(env.client.sent.map((submission) => submission.settings.prompt)).toEqual([frames[0], frames[1], frames[2], frames[1]]);
  }, 15000);

  it("treats a WanGP-reported submission error as a confirmed failure and keeps going", async () => {
    const env = await load();
    env.client.rejectPrompt = frames[0];
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 2)));
    await until(allDone(env, receipt.jobIds));
    expect(receipt.jobIds.map((id) => env.registry.getJob(id)?.status)).toEqual(["failed", "completed"]);
  }, 15000);

  it("cancels a waiting frame before it is ever submitted", async () => {
    const env = await load();
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 3)));
    await env.runner.cancelRuntimeJob(receipt.jobIds[2]);
    await until(allDone(env, receipt.jobIds));
    expect(receipt.jobIds.map((id) => env.registry.getJob(id)?.status)).toEqual(["completed", "completed", "cancelled"]);
    expect(env.client.sent).toHaveLength(2);
  }, 15000);

  it("cancels a render WanGP accepts after cancellation was requested mid-submission", async () => {
    const env = await load();
    let accept!: () => void;
    env.client.hold = new Promise<void>((resolve) => { accept = resolve; });
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 2)));
    await until(() => env.registry.getJob(receipt.jobIds[0])?.statusMessage === "Submitting to WanGP");
    await env.runner.cancelRuntimeJob(receipt.jobIds[0]);
    expect(env.registry.getJob(receipt.jobIds[0])?.status).toBe("cancel_requested");
    accept();
    env.client.hold = undefined;
    await until(allDone(env, receipt.jobIds));
    expect(env.registry.getJob(receipt.jobIds[0])?.status).toBe("cancelled");
    expect(env.client.cancelledIds.size).toBe(1);
    expect(env.registry.getJob(receipt.jobIds[1])?.status).toBe("completed");
  }, 15000);

  it("stops the unstarted frames when a submission's outcome is unknown", async () => {
    const env = await load();
    env.client.lostPrompt = frames[1];
    const receipt = await env.sequence.createImageSequence(approval(frames));
    await until(allDone(env, receipt.jobIds));
    const jobs = receipt.jobIds.map((id) => env.registry.getJob(id)!);
    expect(jobs.map((job) => job.status)).toEqual(["completed", "failed", "cancelled", "cancelled"]);
    expect(jobs[1].error).toMatchObject({ code: "wangp_state_unknown", message: expect.stringContaining("Check the WanGP queue") });
    expect(jobs[2].error?.message).toMatch(/Frame 2's state in WanGP is unknown/);
    expect(env.client.sent).toHaveLength(1);
    expect(env.runner.queuedJobCount()).toBe(0);
  }, 15000);

  it("flags a frame that returns more than one image without counting it complete", async () => {
    const env = await load();
    env.client.outputCount = 2;
    const receipt = await env.sequence.createImageSequence(approval(frames.slice(0, 2)));
    await until(allDone(env, receipt.jobIds));
    const job = env.registry.getJob(receipt.jobIds[0])!;
    expect(job).toMatchObject({ status: "failed", error: { code: "unexpected_output_count" } });
    expect(job.outputIds).toHaveLength(2);
  }, 15000);

  it("clears a sequence only as a whole, and forgets its receipt with it", async () => {
    const env = await load();
    const request = approval(frames.slice(0, 2));
    const receipt = await env.sequence.createImageSequence(request);
    await until(() => env.registry.getJob(receipt.jobIds[0])?.status === "completed");
    expect(env.registry.getJob(receipt.jobIds[1])?.status).not.toBe("completed");
    expect(env.registry.clearFinishedJobs()).toEqual([]);
    await until(allDone(env, receipt.jobIds));
    expect(env.registry.clearFinishedJobs().sort()).toEqual([...receipt.jobIds].sort());
    env.sequence.forgetClearedSequenceReceipts();
    const again = await env.sequence.createImageSequence(request);
    expect(again.batchId).not.toBe(receipt.batchId);
    expect(env.registry.listJobs()).toHaveLength(2);
  }, 15000);
});

describe("sequence approval route", () => {
  it("returns 202 with ordered job IDs, and 400 with the frame number for an invalid set", async () => {
    const env = await load();
    const { POST } = await import("@/app/api/jobs/image-create-batch/route");
    const post = (body: unknown) => POST(new Request("http://localhost/api/jobs/image-create-batch", { method: "POST", body: JSON.stringify(body) }));
    const accepted = await post(approval(frames.slice(0, 2)));
    expect(accepted.status).toBe(202);
    const body = await accepted.json();
    expect(body.jobIds).toEqual(env.registry.listBatchJobs(body.batchId).map((job) => job.id));
    const rejected = await post(approval([frames[0], ""]));
    expect(rejected.status).toBe(400);
    expect((await rejected.json()).error).toBe("Frame 2 is blank.");
    expect(env.registry.listJobs()).toHaveLength(2);
  });
});
