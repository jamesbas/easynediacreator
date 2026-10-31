import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyImageMaskSettings } from "@/lib/wan-gp/image-mask";
import { buildQwenImageEditSettings } from "@/lib/wan-gp/adapters/qwen-image-edit";
import { buildKrea2ImageEditSettings } from "@/lib/wan-gp/adapters/krea2-image-edit";
import { FACE_SWAP_LORAS } from "@/lib/face-swap-preset";
import { imageEditRequestSchema } from "@/lib/requests";
import { resolveSourceMask, storeSourceMask } from "@/lib/services/image-mask-service";
import { resetUploadsForTests, storeImageUpload } from "@/lib/uploads/storage";
import { validateImageBuffer } from "@/lib/uploads/validate-image";
import { editImage } from "@/lib/services/image-edit-service";
import { enqueueJob } from "@/lib/services/job-runner";
import { clearModelCache, getModels } from "@/lib/runtime/model-cache";
import { FakeWanGpClient } from "@/lib/wan-gp/fake-client";
import { setWanGpClientForTests } from "@/lib/wan-gp";
import { resetJobsForTests } from "@/lib/runtime/job-registry";
import { config } from "@/lib/config";
import { registerOutput, resetOutputsForTests } from "@/lib/runtime/output-registry";

vi.mock("@/lib/services/job-runner", () => ({ enqueueJob: vi.fn() }));

const folders: string[] = [];
beforeEach(() => {
  clearModelCache();
  resetJobsForTests();
  resetOutputsForTests();
  setWanGpClientForTests(new FakeWanGpClient());
  vi.mocked(enqueueJob).mockClear();
});
afterEach(async () => {
  resetUploadsForTests();
  await Promise.all(folders.splice(0).map((folder) => fs.rm(folder, { recursive: true, force: true })));
});
async function upload(buffer: Buffer) {
  const saved = await storeImageUpload(buffer, await validateImageBuffer(buffer));
  folders.push(path.dirname(saved.path));
  return saved;
}
const png = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
const schema = { model_def: { inpaint_support: true, inpaint_video_prompt_type: "VAG", model_modes: { choices: [["Masked Denoising", 0], ["LoRA Inpainting", 1]] } } };
const defaults = { prompt: "", negative_prompt: "", image_prompt_type: "", video_prompt_type: "", num_inference_steps: 8, guidance_scale: 1, sample_solver: "euler", activated_loras: [], loras_multipliers: "" };

describe("face-swap masks", () => {
  it("uses a control source, source mask and separate identity without changing Qwen's recipe", () => {
    const request = imageEditRequestSchema.parse({ prompt: "swap", modelKey: "qwen-image-edit", faceSwap: true, sourceUploadId: crypto.randomUUID(), referenceUploadIds: [crypto.randomUUID()] });
    const settings = buildQwenImageEditSettings(request, defaults, schema, "qwen_image_edit_plus2_20B_fixture", "C:\\source.png", ["C:\\face.png"], "C:\\mask.png");
    expect(settings).toMatchObject({ image_mode: 2, image_guide: "C:\\source.png", image_mask: "C:\\mask.png", image_refs: ["C:\\face.png"], video_prompt_type: "VAGI", model_mode: 1, sample_solver: "lightning", num_inference_steps: 4, activated_loras: FACE_SWAP_LORAS.map((lora) => lora.name) });
  });

  it("does not apply Qwen's solver or LoRAs to a masked Krea swap", () => {
    const request = imageEditRequestSchema.parse({ prompt: "swap", modelKey: "krea-2-edit", steps: 8, faceSwap: true, sourceUploadId: crypto.randomUUID(), referenceUploadIds: [crypto.randomUUID()] });
    const settings = buildKrea2ImageEditSettings(request, defaults, schema, "krea2_turbo_identity_edit_v2_fixture", "C:\\source.png", ["C:\\face.png"], "C:\\mask.png");
    expect(settings).toMatchObject({ image_mode: 2, image_refs: ["C:\\face.png"], image_guide: "C:\\source.png", image_mask: "C:\\mask.png", activated_loras: [], num_inference_steps: 8 });
    expect(settings.sample_solver).toBe("euler");
  });

  it("rejects unsupported contracts rather than silently omitting the mask", () => {
    expect(() => applyImageMaskSettings({}, {}, {}, "unadvertised", "source", "mask", ["face"])).toThrow(/does not advertise/);
    expect(() => imageEditRequestSchema.parse({ prompt: "edit", modelKey: "fibo2-edit", sourceUploadId: crypto.randomUUID(), maskUploadId: crypto.randomUUID() })).toThrow(/Face swap enabled/);
  });

  it("binds masks to one source and rejects empty, mismatched and unbound uploads", async () => {
    const first = await upload(await png(32, 24, "#123456"));
    const second = await upload(await png(32, 24, "#123456"));
    const selection = { sourceUploadId: first.id };
    const saved = await storeSourceMask(await png(32, 24, "white"), selection);
    folders.push(path.dirname(saved.path));
    await expect(resolveSourceMask(saved.id, selection)).resolves.toBe(saved.path);
    await expect(resolveSourceMask(saved.id, { sourceUploadId: second.id })).rejects.toThrow(/not saved for this source/);
    await expect(resolveSourceMask(first.id, selection)).rejects.toThrow(/not saved for this source/);
    await expect(storeSourceMask(await png(32, 24, "black"), selection)).rejects.toThrow(/empty/);
    await expect(storeSourceMask(await png(24, 32, "white"), selection)).rejects.toThrow(/dimensions/);
  });

  it("uses orientation-corrected source dimensions", async () => {
    const source = await upload(await sharp({ create: { width: 32, height: 24, channels: 3, background: "#123456" } }).jpeg().withMetadata({ orientation: 6 }).toBuffer());
    const saved = await storeSourceMask(await png(24, 32, "white"), { sourceUploadId: source.id });
    folders.push(path.dirname(saved.path));
    expect(saved).toMatchObject({ width: 24, height: 32 });
  });

  it("binds a mask to an existing image output as well as uploaded sources", async () => {
    const folder = path.join(config.WANGP_OUTPUT_ROOT, crypto.randomUUID());
    await fs.mkdir(folder, { recursive: true });
    folders.push(folder);
    const outputPath = path.join(folder, "image.png");
    await fs.writeFile(outputPath, await png(32, 24, "#123456"));
    const asset = registerOutput({ path: outputPath, workflowType: "image-create", modelKey: "qwen-image", prompt: "fixture" });
    const mask = await storeSourceMask(await png(32, 24, "white"), { sourceAssetId: asset.id });
    folders.push(path.dirname(mask.path));
    await expect(resolveSourceMask(mask.id, { sourceAssetId: asset.id })).resolves.toBe(mask.path);
    expect(mask.maskSourceId).toBe(asset.id);
  });

  it("enqueues masked Krea swaps without extra LoRAs and retains the mask in reusable settings", async () => {
    const source = await upload(await png(32, 24, "#123456"));
    const reference = await upload(await png(32, 24, "#146c63"));
    const mask = await storeSourceMask(await png(32, 24, "white"), { sourceUploadId: source.id });
    folders.push(path.dirname(mask.path));
    const request = imageEditRequestSchema.parse({ prompt: "placeholder", faceSwap: true, modelKey: "krea-2-edit", steps: 8, sourceUploadId: source.id, referenceUploadIds: [reference.id], maskUploadId: mask.id });
    const job = await editImage(request);
    expect(enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ modelType: "krea2_turbo_edit_fixture", settings: expect.objectContaining({ image_mode: 2, image_guide: source.path, image_mask: mask.path, image_refs: [reference.path], activated_loras: [] }) }));
    expect(job.requestSnapshot).toMatchObject({ workflowType: "image-edit", request: { maskUploadId: mask.id, faceSwap: true } });
    const older = (await getModels()).find((model) => model.modelType === "krea2_raw_edit_fixture" && model.workflowType === "image-edit")!;
    await expect(editImage({ ...request, modelKey: older.key })).rejects.toThrow(/requires Qwen 2511/);
    expect(enqueueJob).toHaveBeenCalledTimes(1);
  });
});
