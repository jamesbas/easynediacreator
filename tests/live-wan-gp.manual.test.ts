import { describe, expect, it } from "vitest";
import { FACE_SWAP_LORAS } from "@/lib/face-swap-preset";
import { discoverModels } from "@/lib/wan-gp/discovery";
import { buildFluxKleinImageSettings } from "@/lib/wan-gp/adapters/flux-klein-image";
import { buildFluxKleinEditSettings } from "@/lib/wan-gp/adapters/flux-klein-edit";
import { buildKrea2ImageEditSettings } from "@/lib/wan-gp/adapters/krea2-image-edit";
import { buildLtx2VideoSettings } from "@/lib/wan-gp/adapters/ltx2-video";
import { buildVideoSettings } from "@/lib/wan-gp/adapters/video";
import { buildQwenImageEditSettings } from "@/lib/wan-gp/adapters/qwen-image-edit";
import { LiveWanGpClient } from "@/lib/wan-gp/live-client";
import { DEFAULT_MODEL_SELECTIONS } from "@/lib/runtime/model-preferences";

const runLive = process.env.WANGP_LIVE_TEST === "true";

describe.runIf(runLive)("live WanGP MCP", () => {
  const endpoint = process.env.WANGP_MCP_URL ?? "http://127.0.0.1:7866/mcp";
  const client = new LiveWanGpClient(endpoint, process.env.WANGP_LORA_ROOT);

  it("discovers image and video models", async () => {
    await expect(client.listModels("image")).resolves.not.toHaveLength(0);
    await expect(client.listModels("video")).resolves.not.toHaveLength(0);
  });

  it("resolves configured application models", async () => {
    const models = await discoverModels(client, DEFAULT_MODEL_SELECTIONS);
    expect(models.find((model) => model.workflowType === "image-edit" && model.key === "qwen-image-edit")?.modelType).toBe("qwen_image_edit_plus2_20B");
    expect(models.find((model) => model.workflowType === "video-create" && model.modelType === "ltx2_22B_distilled_1_1")).toBeTruthy();
  });

  it("discovers and adapts a non-LTX text-to-video model", async () => {
    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "video-create" && !candidate.modelType?.toLowerCase().startsWith("ltx2"));
    expect(model?.modelType).toBeTruthy();

    const settings = buildVideoSettings(
      { prompt: "Clouds crossing a mountain", negativePrompt: "blurry", modelKey: model!.key, durationSeconds: 5, sourceStrength: 0.85, steps: 8, loras: [], advanced: {} },
      model!.defaults,
      model!.schema,
      model!.modelType!,
    );
    expect(settings.prompt).toBe("Clouds crossing a mountain");
    expect(settings).not.toHaveProperty("image_start");
  });

  it("builds current Flux Klein settings without image_mode or CFG", async () => {
    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "image-create" && candidate.key === "flux-klein-9b");
    expect(model?.modelType).toBeTruthy();

    const settings = buildFluxKleinImageSettings(
      { prompt: "A lighthouse at sunset", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [], advanced: {} },
      model!.defaults,
      model!.schema,
      model!.modelType!,
    );
    expect(settings).not.toHaveProperty("image_mode");
    expect(settings).not.toHaveProperty("guidance_scale");
  });

  it.each(["flux2_klein_9b", "flux2_klein_9b_kv", "flux2_klein_base_9b"])("builds Flux Klein create and edit settings against the installed contract (%s)", async (modelType) => {
    const [defaults, schema] = await Promise.all([client.getDefaultSettings(modelType), client.getModelSchema(modelType)]);
    const settings = buildFluxKleinImageSettings(
      { prompt: "A blue ceramic mug on a wooden table", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [], advanced: {} },
      defaults, schema, modelType,
    );

    expect(settings).toMatchObject({ prompt: "A blue ceramic mug on a wooden table", resolution: "1024x1024", num_inference_steps: 4, image_prompt_type: "", video_prompt_type: "", activated_loras: [], loras_multipliers: "" });
    const editSettings = buildFluxKleinEditSettings(
      { prompt: "Make the mug blue", negativePrompt: "blurry", modelKey: "flux-klein-9b", steps: 4, faceSwap: false, sharpenUnblur: false, loras: [], advanced: {} },
      defaults, schema, modelType, "C:\\input\\mug.png",
    );
    expect(editSettings).toMatchObject({ prompt: "Make the mug blue", image_refs: ["C:\\input\\mug.png"], video_prompt_type: "KI" });
    for (const result of [settings, editSettings]) {
      if (modelType === "flux2_klein_9b_kv") expect(result).not.toHaveProperty("negative_prompt");
      else expect(result.negative_prompt).toBe("blurry");
    }
  }, 30_000);

  it("builds current Krea Turbo Edit settings without CFG", async () => {    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "image-edit" && candidate.key === "krea-2-edit");
    expect(model?.modelType).toBe("krea2_turbo_edit");

    const settings = buildKrea2ImageEditSettings(
      { prompt: "Make the coat red", negativePrompt: "", modelKey: "krea-2-edit", steps: 8, guidanceScale: 0, faceSwap: false, sharpenUnblur: false, loras: [], advanced: {} },
      model!.defaults,
      model!.schema,
      model!.modelType!,
      "C:\\input\\source.png",
    );
    expect(settings).not.toHaveProperty("guidance_scale");
    expect(settings).not.toHaveProperty("cfg_scale");
  });

  it("builds LTX start-image settings with a discovered LoRA", async () => {
    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "video-create" && candidate.modelType === "ltx2_22B_distilled_1_1");
    expect(model?.modelType).toBeTruthy(); expect(model?.loraCatalog.loras.length).toBeGreaterThan(0);
    const lora = model!.loraCatalog.loras[0];
    const settings = buildLtx2VideoSettings(
      { prompt: "Camera push", negativePrompt: "blurry", modelKey: "ltx-2", startAssetId: crypto.randomUUID(), durationSeconds: 15, sourceStrength: 0.85, steps: 8, loras: [{ name: lora, strength: 0.8 }], advanced: {} },
      model!.defaults, model!.schema, model!.modelType!, "C:\\input\\start.png",
    );
    expect(settings).toMatchObject({ image_prompt_type: "S", image_start: "C:\\input\\start.png", video_length: 361, input_video_strength: 0.85, num_inference_steps: 8, activated_loras: [lora], loras_multipliers: "0.8" });
    expect(settings).not.toHaveProperty("duration_seconds");
  });

  it("widens the H3 sliding window to the 481 frames the model accepts", async () => {
    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "video-create" && candidate.modelType?.includes("minimax_h3"));
    expect(model?.modelType).toBeTruthy();
    // WanGP ships 362 as the stored window and reports it as `frames_maximum`.
    expect(model!.defaults.sliding_window_size).toBe(362);

    const settings = buildVideoSettings(
      { prompt: "A keeper crosses the gantry", negativePrompt: "", modelKey: model!.key, durationSeconds: 20, sourceStrength: 0.85, steps: 8, loras: [], advanced: {} },
      model!.defaults, model!.schema, model!.modelType!,
    );
    expect(settings).toMatchObject({ video_length: 481, sliding_window_size: 481 });
  });

  it("builds Qwen image-edit settings with a source reference", async () => {    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "image-edit" && candidate.key === "qwen-image-edit");
    expect(model?.modelType).toBeTruthy();
    const sourcePath = "C:\\input\\source.png";
    const settings = buildQwenImageEditSettings(
      { sourceAssetId: crypto.randomUUID(), referenceUploadIds: [], referenceAssetIds: [], faceSwap: false, sharpenUnblur: false, prompt: "Change the sky", negativePrompt: "blurry", modelKey: "qwen-image-edit", steps: 20, loras: [], advanced: {} },
      model!.defaults, model!.schema, model!.modelType!, sourcePath, ["C:\\input\\reference.png"],
    );
    expect(settings).toMatchObject({ image_refs: [sourcePath, "C:\\input\\reference.png"], video_prompt_type: "KI", num_inference_steps: 20 });
    expect(settings).not.toHaveProperty("image_guide");
  });

  it("builds a Qwen face swap against the current schema", async () => {
    const model = (await discoverModels(client, DEFAULT_MODEL_SELECTIONS)).find((candidate) => candidate.workflowType === "image-edit" && candidate.key === "qwen-image-edit");
    expect(model?.modelType).toBeTruthy();
    const settings = buildQwenImageEditSettings(
      { sourceAssetId: crypto.randomUUID(), referenceUploadIds: [crypto.randomUUID()], referenceAssetIds: [], faceSwap: true, sharpenUnblur: false, prompt: "replaced server-side", negativePrompt: "blurry", modelKey: "qwen-image-edit", steps: 20, loras: [], advanced: {} },
      model!.defaults, model!.schema, model!.modelType!, "C:\\input\\source.png", ["C:\\input\\face.png"],
    );
    expect(settings).toMatchObject({ sample_solver: "lightning", activated_loras: FACE_SWAP_LORAS.map((lora) => lora.name) });
    expect(settings).not.toHaveProperty("mask_expand");
  });
});
