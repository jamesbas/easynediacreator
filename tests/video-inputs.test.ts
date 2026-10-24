import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { videoCreateRequestSchema } from "@/lib/requests";
import { resetJobsForTests } from "@/lib/runtime/job-registry";
import { getModels } from "@/lib/runtime/model-cache";
import { enqueueJob } from "@/lib/services/job-runner";
import { createVideo } from "@/lib/services/video-create-service";
import type { ModelOption } from "@/lib/types";
import { resetUploadsForTests, storeImageUpload } from "@/lib/uploads/storage";
import { requiresVideoStartFrame } from "@/lib/wan-gp/video-inputs";

vi.mock("@/lib/runtime/model-cache", () => ({ getModels: vi.fn() }));
vi.mock("@/lib/services/job-runner", () => ({ enqueueJob: vi.fn() }));

const ref2vaModel: ModelOption = {
  key: "minimax_h3_ref2va_pruned_pdd",
  logicalKey: "minimax_h3_ref2va_pruned_pdd",
  modelType: "minimax_h3_ref2va_pruned_pdd",
  displayName: "MiniMax H3 Ref2VA PDD 8-S",
  workflowType: "video-create",
  availability: "available",
  visible: true,
  capabilities: ["image-to-video", "start-frame", "end-frame", "reference-image"],
  maxReferenceImages: 8,
  defaults: { prompt: "", image_prompt_type: "SE", video_prompt_type: "", video_length: 124, num_inference_steps: 8, input_video_strength: 1, resolution: "832x480" },
  schema: {
    model_def: { fps: 24, frames_minimum: 107, frames_steps: 17 },
    metadata: { media_inputs: { image: { start: true, end: true, reference: true } } },
  },
  loraCatalog: { supported: false, loras: [] },
  candidates: [],
};

describe("video frame requirements", () => {
  it.each([
    "minimax_h3_ref2va",
    "minimax_h3_ref2va_pruned_pdd",
    "minimax_h3_ref2va_pruned",
    "MINIMAX_H3_REF2VA_PDD",
  ])("does not require a start frame for %s without text-to-video metadata", (modelType) => {
    expect(requiresVideoStartFrame({ ...ref2vaModel, modelType })).toBe(false);
  });

  it.each(["minimax_h3_fl2va_pruned_pdd", "wan_i2v", "other_ref2va"])("keeps the start requirement for %s", (modelType) => {
    expect(requiresVideoStartFrame({ ...ref2vaModel, modelType })).toBe(true);
  });

  it("preserves text-to-video support on other models", () => {
    expect(requiresVideoStartFrame({ modelType: "ltx2_22B", capabilities: ["text-to-video"] })).toBe(false);
    expect(requiresVideoStartFrame({ capabilities: ["image-to-video"] })).toBe(true);
  });
});

describe("REF2VA video submissions", () => {
  beforeEach(() => {
    resetJobsForTests();
    resetUploadsForTests();
    vi.clearAllMocks();
    vi.mocked(getModels).mockResolvedValue([ref2vaModel]);
  });

  it.each([
    { frames: "", references: 1 },
    { frames: "", references: 2 },
    { frames: "S", references: 1 },
    { frames: "E", references: 1 },
    { frames: "SE", references: 2 },
  ])("submits $references reference(s) with frame mode '$frames'", async ({ frames, references }) => {
    const buffer = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#3a7d68" } }).png().toBuffer();
    const uploads = await Promise.all(Array.from({ length: references + 2 }, () => storeImageUpload(buffer, { mime: "image/png", extension: "png", width: 64, height: 64 })));
    const referenceUploads = uploads.slice(2);
    const request = videoCreateRequestSchema.parse({
      modelKey: ref2vaModel.key,
      prompt: "The referenced subjects walk along a quiet beach",
      durationSeconds: 5,
      startUploadId: frames.includes("S") ? uploads[0].id : undefined,
      endUploadId: frames.includes("E") ? uploads[1].id : undefined,
      referenceUploadIds: referenceUploads.map((upload) => upload.id),
    });

    const job = await createVideo(request);

    expect(enqueueJob).toHaveBeenCalledExactlyOnceWith({
      jobId: job.id,
      modelType: ref2vaModel.modelType,
      settings: expect.objectContaining({
        image_prompt_type: frames,
        image_refs: referenceUploads.map((upload) => upload.path),
        video_prompt_type: "I",
      }),
    });
    const settings = vi.mocked(enqueueJob).mock.calls[0][0].settings;
    if (frames.includes("S")) expect(settings.image_start).toBe(uploads[0].path);
    else expect(settings).not.toHaveProperty("image_start");
    if (frames.includes("E")) expect(settings.image_end).toBe(uploads[1].path);
    else expect(settings).not.toHaveProperty("image_end");
  });

  it("still rejects a missing start frame on another reference-capable image-to-video model", async () => {
    const model = { ...ref2vaModel, key: "other_i2v", modelType: "other_i2v" };
    vi.mocked(getModels).mockResolvedValue([model]);

    await expect(createVideo(videoCreateRequestSchema.parse({ modelKey: model.key, prompt: "A moving scene" })))
      .rejects.toThrow("requires a start image");
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  it("does not treat a missing uploaded frame as an intentional omission", async () => {
    await expect(createVideo(videoCreateRequestSchema.parse({
      modelKey: ref2vaModel.key,
      prompt: "A moving scene",
      startUploadId: crypto.randomUUID(),
    }))).rejects.toThrow("Start image could not be found");
    expect(enqueueJob).not.toHaveBeenCalled();
  });
});
