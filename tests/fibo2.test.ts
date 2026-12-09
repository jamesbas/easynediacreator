import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { imageCreateRequestSchema, imageEditRequestSchema } from "@/lib/requests";
import { clearModelCache, getModels } from "@/lib/runtime/model-cache";
import { resetJobsForTests } from "@/lib/runtime/job-registry";
import { createImage } from "@/lib/services/image-create-service";
import { editImage } from "@/lib/services/image-edit-service";
import { admitJobs, enqueueJob } from "@/lib/services/job-runner";
import { resetUploadsForTests, storeImageUpload } from "@/lib/uploads/storage";
import { setWanGpClientForTests } from "@/lib/wan-gp";
import { buildFibo2ImageSettings } from "@/lib/wan-gp/adapters/fibo2-image";
import { FakeWanGpClient } from "@/lib/wan-gp/fake-client";
import { lockedGuidanceScale } from "@/lib/wan-gp/image-guidance";
import { getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { getLoraDirectoryName } from "@/lib/wan-gp/local-lora-catalog";
import { supportsTextToImage } from "@/lib/wan-gp/text-to-image";

vi.mock("@/lib/services/job-runner", async () => {
  const { createJob } = await import("@/lib/runtime/job-registry");
  return { enqueueJob: vi.fn(), admitJobs: vi.fn((admissions: Array<{ job: Parameters<typeof createJob>[0] }>) => admissions.map((admission) => createJob(admission.job))) };
});

const caption = { short_description: 'A matte blue mug labeled "TEA".', objects: [{ description: "A matte blue ceramic mug", location: "left" }], text_render: [{ text: "TEA", location: "on the mug", typography: "bold sans-serif" }] };
const createRequest = () => imageCreateRequestSchema.parse({ modelKey: "fibo2", prompt: JSON.stringify(caption, null, 2), steps: 50, guidanceScale: 5, seed: 123, resolution: "1024x1024", count: 2 });
const editRequest = () => imageEditRequestSchema.parse({ modelKey: "fibo2-edit", prompt: "The jacket is dark green.", steps: 4, guidanceScale: 9, seed: 456 });

async function sourceImage() {
  const buffer = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#123456" } }).png().toBuffer();
  return storeImageUpload(buffer, { mime: "image/png", extension: "png", width: 64, height: 64 });
}

describe("Fibo 2.0 workflow support", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearModelCache();
    resetJobsForTests();
    resetUploadsForTests();
    setWanGpClientForTests(new FakeWanGpClient());
  });

  it("offers only Dev for creation, both checkpoints for editing, and three references alongside a source", async () => {
    const models = await getModels();
    expect(models.filter((model) => model.logicalKey === "fibo2").map((model) => model.modelType)).toEqual(["fibo2_dev_fixture"]);
    const edits = models.filter((model) => model.logicalKey === "fibo2-edit");
    expect(edits.map((model) => model.modelType)).toEqual(["fibo2_dev_fixture", "fibo2_edit_turbo_fixture"]);
    expect(edits.every((model) => model.visible && model.maxReferenceImages === 4 && model.sourceUsesReferenceSlot)).toBe(true);
    expect(supportsTextToImage(edits.find((model) => model.modelType === "fibo2_edit_turbo_fixture")!)).toBe(false);
    expect(supportsTextToImage(edits.find((model) => model.modelType === "fibo2_dev_fixture")!)).toBe(true);
    expect(edits.find((model) => model.key === "fibo2-edit")?.defaults.num_inference_steps).toBe(4);
    expect(models.find((model) => model.key === "fibo2")?.defaults.num_inference_steps).toBe(50);
  });

  it("uses near-megapixel fallback canvases on the required 16-pixel grid", () => {
    for (const resolution of getImageFallbackResolutions("fibo2")) {
      expect(typeof resolution).toBe("string");
      const [width, height] = String(resolution).split("x").map(Number);
      expect(width % 16).toBe(0);
      expect(height % 16).toBe(0);
      expect(width * height).toBeGreaterThan(1_000_000);
      expect(width * height).toBeLessThan(1_100_000);
    }
    expect(getImageFallbackResolutions("fibo2-edit")).toEqual(getImageFallbackResolutions("fibo2"));
    expect(getLoraDirectoryName({ metadata: { family: "fibo2" } })).toBe("fibo2");
    expect(lockedGuidanceScale("fibo2-edit", "fibo2_edit_turbo")).toBe(1);
    expect(lockedGuidanceScale("fibo2-edit", "fibo2_dev")).toBeUndefined();
  });

  it("sends a complete scene JSON and fixed seed through the creation service", async () => {
    const job = await createImage(createRequest());
    expect(job.requestSnapshot.request).toMatchObject({ seed: 123, resolution: "1024x1024", steps: 50, guidanceScale: 5 });
    expect(JSON.parse(job.prompt)).toEqual(caption);
    expect(admitJobs).toHaveBeenCalledWith([expect.objectContaining({ modelType: "fibo2_dev_fixture", settings: expect.objectContaining({ prompt: JSON.stringify(caption), seed: 123, num_inference_steps: 50, guidance_scale: 5, batch_size: 2, video_prompt_type: "", image_refs: [], multi_prompts_gen_type: "FG" }) })]);
  });

  it("clears inherited control state and a second prompt enhancer", async () => {
    const defaults = { ...await new FakeWanGpClient().getDefaultSettings("fibo2_dev_fixture"), image_mode: 2, image_refs: ["old"], image_guide: "old", image_mask: "old", image_prompt_type: "V", video_prompt_type: "VA", prompt_enhancer: "T1", remove_background_images_ref: 1, denoising_strength: 0.3 };
    const settings = buildFibo2ImageSettings(createRequest(), defaults, {}, "fibo2_dev_fixture");
    expect(settings).toMatchObject({ image_mode: 1, image_refs: [], image_guide: null, image_mask: null, image_prompt_type: "", video_prompt_type: "", prompt_enhancer: "", remove_background_images_ref: 0, denoising_strength: 1, masking_strength: 1 });
  });

  it("supports compact MCP contracts that omit mode and Turbo guidance controls", () => {
    const defaults = { prompt: "", video_prompt_type: "", image_prompt_type: "", num_inference_steps: 4, resolution: "1024x1024", seed: -1 };
    const schema = { metadata: { media_inputs: { image: { reference: true, mask: true } } } };
    const settings = buildFibo2ImageSettings(editRequest(), defaults, schema, "fibo2_edit_turbo", "C:\\input\\source.png");
    expect(settings).toMatchObject({ image_refs: ["C:\\input\\source.png"], video_prompt_type: "I", image_mask: null, num_inference_steps: 4 });
    expect(settings).not.toHaveProperty("image_mode");
    expect(settings).not.toHaveProperty("guidance_scale");
    expect(settings).not.toHaveProperty("negative_prompt");
  });

  it("routes source and references in order, honors the canvas, and neutralizes Turbo CFG and negatives", async () => {
    const source = await sourceImage();
    const reference = await sourceImage();
    await editImage({ ...editRequest(), sourceUploadId: source.id, referenceUploadIds: [reference.id] });
    expect(enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ modelType: "fibo2_edit_turbo_fixture", settings: expect.objectContaining({ image_refs: [source.path, reference.path], video_prompt_type: "I", num_inference_steps: 4, guidance_scale: 1, negative_prompt: "", seed: 456 }) }));
  });

  it("does not allow Turbo to render without a source or exceed four total input images", async () => {
    await expect(editImage(editRequest())).rejects.toThrow(/requires a source image/);
    const source = await sourceImage();
    await expect(editImage({ ...editRequest(), sourceUploadId: source.id, referenceUploadIds: [source.id, source.id, source.id, source.id] })).rejects.toThrow(/at most 3 reference images alongside/);
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it("supports text-only generation through Dev's edit option", async () => {
    const model = (await getModels()).find((model) => model.workflowType === "image-edit" && model.modelType === "fibo2_dev_fixture")!;
    await editImage({ ...editRequest(), modelKey: model.key, steps: 40, guidanceScale: 5 });
    expect(enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ modelType: "fibo2_dev_fixture", settings: expect.objectContaining({ image_refs: [], video_prompt_type: "", guidance_scale: 5, num_inference_steps: 40 }) }));
  });

  it("rejects malformed JSON and off-grid dimensions instead of rendering a broken caption", () => {
    expect(() => buildFibo2ImageSettings({ ...createRequest(), prompt: '{"short_description":' }, {}, {}, "fibo2_dev_fixture")).toThrow(/valid JSON/);
    expect(() => buildFibo2ImageSettings({ ...createRequest(), resolution: "1025x1024" }, {}, {}, "fibo2_dev_fixture")).toThrow(/multiples of 16/);
    expect(() => buildFibo2ImageSettings(createRequest(), {}, {}, "fibo2_edit_turbo_fixture")).toThrow(/requires a source image/);
  });
});
