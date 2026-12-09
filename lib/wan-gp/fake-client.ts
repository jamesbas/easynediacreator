import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import { config } from "@/lib/config";
import type { WanGpClient, WanGpJobSnapshot, WanGpModelSummary } from "./client";

const fakeModels: WanGpModelSummary[] = [
  { modelType: "qwen_image_fixture", name: "Qwen Image", family: "qwen", output: "image", inputs: ["text"] },
  { modelType: "qwen_image_edit_fixture", name: "Qwen Image 2511 Edit", family: "qwen", output: "image", inputs: ["text", "image"] },
  { modelType: "flux_klein_9b_fixture", name: "Flux.2 Klein 9B", family: "flux", output: "image", inputs: ["text", "image"] },
  { modelType: "krea2_raw_fixture", name: "Krea 2 RAW", family: "krea2", output: "image", inputs: ["text"] },
  { modelType: "krea2_turbo_fixture", name: "Krea 2 Turbo", family: "krea2", output: "image", inputs: ["text"] },
  { modelType: "krea2_raw_edit_fixture", name: "Krea 2 RAW Identity Edit v1.2", family: "krea2", output: "image", inputs: ["text", "image"] },
  { modelType: "krea2_turbo_edit_fixture", name: "Krea 2 Turbo Identity Edit v2", family: "krea2", output: "image", inputs: ["text", "image"] },
  { modelType: "fibo2_dev_fixture", name: "Fibo 2.0 Dev", family: "fibo2", output: "image", inputs: ["text", "image"] },
  { modelType: "fibo2_edit_turbo_fixture", name: "Fibo 2.0 Edit Turbo", family: "fibo2", output: "image", inputs: ["text", "image"] },
  { modelType: "ltx2_fixture", name: "LTX-2 Distilled", family: "ltx2", output: "video", inputs: ["text", "image"], finetune: false },
  { modelType: "minimax_video_fixture", name: "MiniMax Video", family: "minimax", output: "video", inputs: ["text"], finetune: false },
];
const execFileAsync = promisify(execFile);

export class FakeWanGpClient implements WanGpClient {
  private readonly jobs = new Map<string, WanGpJobSnapshot & { createdAt: number; modelType: string; settings: Record<string, unknown> }>();
  private readonly submissions: { modelType: string; settings: Record<string, unknown> }[] = [];
  async ping() { return { connected: true, version: "fake-1.0" }; }
  async getMaskSupport() { return { supported: true, fake: true }; }
  async createImageMask(sourcePath: string, keywords: string[]) {
    if (!keywords.length) throw new Error("Describe the face to mask.");
    const { width, height } = await sharp(sourcePath).autoOrient().toBuffer({ resolveWithObject: true }).then(({ info }) => info);
    const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="black"/><ellipse cx="${width / 2}" cy="${height * 0.35}" rx="${width * 0.16}" ry="${height * 0.2}" fill="white"/></svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
  async listModels(output?: "image" | "video") { return fakeModels.filter((model) => !output || model.output === output); }
  async getModelMetadata(modelType: string) {
    const model = this.requireModel(modelType);
    // WanGP's own vocabulary, underscored, so the fixtures exercise the same
    // normalization the live server's names go through.
    const capabilities = model.family === "fibo2" && /turbo/i.test(modelType) ? ["image_to_image", "reference_images"] : model.output !== "video" ? ["text_to_image"] : model.family === "ltx2" ? ["text_to_video", "image_to_video"] : ["text_to_video"];
    // Start and end frames are read off `media_inputs`, never off `capabilities`.
    const mediaInputs = model.family === "ltx2"
      ? { media_inputs: { image: { start: true, end: true } } }
      : model.family === "minimax"
        // The MiniMax fixture stands in for H3 Ref2VA, which publishes a reference
        // selector; FL2VA does not, so the flag alone must never be enough.
        ? { media_inputs: { image: { reference: true, multiple_references: true } }, setting_values: { video_prompt_type: { image_ref_choices: { choices: [{ label: "Generate without Reference Images", value: "" }, { label: "Use Reference Images", value: "I" }] } } } }
        : {};
    return { ...model, ...mediaInputs, capabilities };
  }
  async getModelAvailability(modelType: string) { this.requireModel(modelType); return { status: "available" as const }; }
  async getDefaultSettings(modelType: string) {
    const model = this.requireModel(modelType);
    if (model.family === "fibo2") return { prompt: "", negative_prompt: "", image_mode: 1, resolution: "1024x1024", batch_size: 1, num_inference_steps: /turbo/i.test(modelType) ? 4 : 50, guidance_scale: /turbo/i.test(modelType) ? 1 : 5, prompt_enhancer: "", video_prompt_type: "", multi_prompts_gen_type: "FG", image_refs: [], image_guide: null, image_mask: null, image_prompt_type: "", remove_background_images_ref: 0, denoising_strength: 1, masking_strength: 1, seed: -1 };
    if (model.output === "video") return { prompt: "", ...(model.family === "ltx2" ? { negative_prompt: "", input_video_strength: 0.85 } : {}), resolution: "1280x720", duration_seconds: 15, force_fps: 24, num_inference_steps: 8, guidance_scale: 3, sample_solver: "distilled_8_steps", scheduler_type: "normal" };
    // Krea 2 Turbo is step-distilled and refuses guidance, mirroring WanGP's own defaults.
    const distilled = model.family === "krea2" && /turbo/i.test(model.name);
    const guidance = model.family === "krea2" ? (distilled ? undefined : 3.5) : model.family === "qwen" ? 4 : model.family === "flux" ? undefined : 5;
    return { resolution: "1024x1024", count: 1, num_inference_steps: distilled ? 8 : 20, ...(guidance === undefined ? {} : { guidance_scale: guidance }), sample_solver: "euler", scheduler_type: "normal" };
  }
  async getModelSchema(modelType: string): Promise<Record<string, unknown>> {
    const model = this.requireModel(modelType);
    const supportsGuidance = model.family !== "flux" && !(model.family === "krea2" && /turbo/i.test(model.name));
    const resolutions = model.output === "video" ? [["Landscape 720p", "1280x720"], ["Portrait 720p", "720x1280"]] : [["Square", "1024x1024"], ["Landscape", "1344x768"], ["Portrait", "768x1344"]];
    const sampleSolvers = model.output === "video" ? [["Distilled 8 Steps", "distilled_8_steps"], ["Euler", "euler"], ["HQ", "res2s"]] : [["Euler", "euler"], ["DPM++", "dpm++"], ["Lightning", "lightning"]];
    return {
      model_def: { resolutions, sample_solvers: sampleSolvers, ...(model.output === "video" ? { duration_slider: { min: 1, max: 20, increment: 1, default: 15 } } : /edit/.test(modelType) && ["qwen", "krea2"].includes(model.family) ? { inpaint_support: true, inpaint_video_prompt_type: "VAG", model_modes: { choices: [["Masked Denoising", 0], ["LoRA Inpainting", 1]] } } : {}) },
      setting_values: { sample_solver: { choices: sampleSolvers }, scheduler_type: { choices: [["Normal", "normal"], ["Karras", "karras"]] } },
      properties: {
        ...(model.output === "image" ? { negative_prompt: { type: "string" } } : {}),
        num_inference_steps: { min: 1, max: 200, step: 1 },
        ...(supportsGuidance ? { guidance_scale: { min: 0, max: 30, step: 0.1 } } : {}),
        scheduler_type: { choices: [["Normal", "normal"], ["Karras", "karras"]] },
        ...(model.output === "video" ? { force_fps: { min: 1, max: 60, step: 1 } } : {}),
      },
      supportsEndFrame: model.output === "video",
      resolutions: resolutions.map(([, value]) => value),
      maxOutputs: model.output === "image" ? 4 : undefined,
    };
  }
  async listLoras(modelType: string) {
    const model = this.requireModel(modelType);
    const loras = model.family === "ltx2" ? ["cinematic-motion.safetensors", "handheld-camera.sft"] : model.family === "minimax" || model.family === "fibo2" ? [] : model.family === "flux" ? ["graphic-novel.safetensors", "soft-light.safetensors"] : model.family === "krea2" ? ["krea2-film-grain.safetensors", "krea2-portrait.safetensors"] : ["editorial-style.safetensors", "product-photo.sft", "Qwen-Lightning-4steps.safetensors", "bfs_head_v5_2511_merged_version_rank_16_fp16.safetensors", "Qwen-Image-Edit-Unblur-Upscale_20.safetensors"];
    const accelerationPresets = modelType === "qwen_image_fixture" ? [{ id: "fixture-qwen-lightning", label: "Lightning Qwen - 4 Steps", modelTypes: [modelType], workflowTypes: ["image-create" as const], loras: [{ filename: "Qwen-Lightning-4steps.safetensors", multiplier: 1, required: true, role: "single" as const }], settings: { numInferenceSteps: 4, guidanceScale: 1, sampleSolver: "lightning" }, source: "mcp" as const, confidence: "authoritative" as const, evidence: [{ source: "mcp" as const, detail: "Fixture accelerator preset" }] }] : [];
    return { supported: true, loras, accelerationPresets };
  }
  async generate(modelType: string, settings: Record<string, unknown>) { this.requireModel(modelType); this.submissions.push({ modelType, settings: structuredClone(settings) }); const jobId = crypto.randomUUID(); this.jobs.set(jobId, { id: jobId, status: "queued", progressPercent: 0, statusMessage: "Queued by fake WanGP", createdAt: Date.now(), modelType, settings }); return { jobId }; }
  getLastSubmissionForTests() { return this.submissions.at(-1); }
  async getJob(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error("WanGP job was not found.");
    if (["cancelled", "failed", "completed"].includes(job.status)) return { ...job };
    const elapsed = Date.now() - job.createdAt;
    if (elapsed < 250) return { ...job };
    if (elapsed < 900) { Object.assign(job, { status: "running", progressPercent: 38, statusMessage: "Loading local model" }); return { ...job }; }
    if (elapsed < 1500) { Object.assign(job, { status: "running", progressPercent: 76, statusMessage: "Rendering output" }); return { ...job }; }
    const outputPath = await this.createFixtureOutput(job);
    Object.assign(job, { status: "completed", progressPercent: 100, statusMessage: "Completed", outputPaths: [outputPath] });
    return { ...job };
  }
  async cancelJob(jobId: string) { const job = await this.getJob(jobId); this.jobs.set(jobId, { ...job, status: "cancelled", statusMessage: "Cancelled" }); }
  private requireModel(modelType: string) { const model = fakeModels.find((candidate) => candidate.modelType === modelType); if (!model) throw new Error(`Unknown fixture model: ${modelType}`); return model; }
  private async createFixtureOutput(job: { id: string; modelType: string; settings: Record<string, unknown> }) {
    await fs.mkdir(config.WANGP_OUTPUT_ROOT, { recursive: true });
    if (this.requireModel(job.modelType).output === "video") {
      const videoPath = path.join(config.WANGP_OUTPUT_ROOT, `${job.id}.mp4`);
      try { await fs.access(videoPath); return videoPath; } catch {}
      await execFileAsync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=0x153f3b:s=1280x720:d=2", "-vf", "format=yuv420p", "-c:v", "libx264", "-movflags", "+faststart", "-y", videoPath]);
      return videoPath;
    }
    const outputPath = path.join(config.WANGP_OUTPUT_ROOT, `${job.id}.png`);
    try { await fs.access(outputPath); return outputPath; } catch {}
    const prompt = String(job.settings.prompt ?? "Generated locally").replace(/[<>&'\"]/g, " ").slice(0, 90);
    const svg = `<svg width="1344" height="768" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#153f3b"/><stop offset=".55" stop-color="#e34b2f"/><stop offset="1" stop-color="#edb52d"/></linearGradient></defs><rect width="1344" height="768" fill="url(#g)"/><circle cx="1080" cy="190" r="230" fill="#fff" opacity=".15"/><path d="M0 590 Q300 410 590 610 T1344 530 V768 H0Z" fill="#102d2b" opacity=".72"/><text x="72" y="650" fill="white" font-size="34" font-family="sans-serif" font-weight="600">${prompt}</text><text x="74" y="704" fill="white" opacity=".7" font-size="18" font-family="monospace">EASY MEDIA GENERATOR / FAKE WANGP OUTPUT</text></svg>`;
    await sharp(Buffer.from(svg)).png().toFile(outputPath);
    return outputPath;
  }
}