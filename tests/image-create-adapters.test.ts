import { describe, expect, it } from "vitest";
import { buildFluxKleinImageSettings } from "@/lib/wan-gp/adapters/flux-klein-image";
import { buildQwenImageSettings } from "@/lib/wan-gp/adapters/qwen-image";

describe("image-create adapters", () => {
  it("clears inherited Flux control-image mode for text-to-image generation", () => {
    const settings = buildFluxKleinImageSettings(
      { prompt: "Sunset at the beach", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [], advanced: {} },
      { image_mode: 1, image_prompt_type: "", video_prompt_type: "MV", image_guide: "C:\\stale\\control.png", image_refs: ["C:\\stale\\reference.png"], image_mask: "C:\\stale\\mask.png", prompt: "", negative_prompt: "", resolution: "1088x1920", num_inference_steps: 8, prompt_enhancer: "T", override_profile: -1, activated_loras: ["stale.safetensors"], loras_multipliers: "1" },
      {},
      "flux2_klein_9b",
    );

    expect(settings).toMatchObject({ image_mode: 1, image_prompt_type: "", video_prompt_type: "", image_guide: null, image_refs: [], image_mask: null, prompt: "Sunset at the beach", resolution: "1024x1024", num_inference_steps: 4, prompt_enhancer: "", override_profile: 4.5, activated_loras: [], loras_multipliers: "" });
  });

  it("supports current Flux Klein defaults without image_mode or guidance", () => {
    const settings = buildFluxKleinImageSettings(
      { prompt: "Sunset at the beach", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [], advanced: {} },
      { prompt: "", negative_prompt: "", image_prompt_type: "", video_prompt_type: "", prompt_enhancer: "", resolution: "1024x1024", num_inference_steps: 4, override_profile: -1, activated_loras: [], loras_multipliers: "" },
      { metadata: { media_inputs: { image: { reference: true, control: true, mask: true } }, capabilities: { lora: true } } },
      "flux2_klein_9b",
    );

    expect(settings).toMatchObject({ prompt: "Sunset at the beach", image_prompt_type: "", video_prompt_type: "", num_inference_steps: 4, override_profile: 4.5 });
    expect(settings).not.toHaveProperty("image_mode");
    expect(settings).not.toHaveProperty("guidance_scale");
  });

  it("creates Flux Klein images when the installed contract omits override_profile", () => {
    const settings = buildFluxKleinImageSettings(
      { prompt: "Sunset at the beach", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [{ name: "landscape.safetensors", strength: 0.8 }], advanced: {} },
      { prompt: "", negative_prompt: "", image_prompt_type: "", video_prompt_type: "", resolution: "1024x1024", batch_size: 1, num_inference_steps: 4, seed: -1, activated_loras: [], loras_multipliers: "" },
      { model_def: { inpaint_support: true }, metadata: { media_inputs: { image: { reference: true, control: true, mask: true } }, capabilities: { lora: true } } },
      "flux2_klein_9b",
    );

    expect(settings).toMatchObject({ prompt: "Sunset at the beach", resolution: "1024x1024", num_inference_steps: 4, image_prompt_type: "", video_prompt_type: "", activated_loras: ["landscape.safetensors"], loras_multipliers: "0.8" });
    expect(settings).not.toHaveProperty("override_profile");
  });

  it("applies the Flux memory recipe when only the schema exposes override_profile", () => {
    const settings = buildFluxKleinImageSettings(
      { prompt: "Sunset at the beach", negativePrompt: "blurry", modelKey: "flux-klein-9b", count: 1, steps: 4, loras: [], advanced: {} },
      { prompt: "", negative_prompt: "", image_prompt_type: "", video_prompt_type: "", resolution: "1024x1024", num_inference_steps: 4 },
      { properties: { override_profile: { type: "number" } } },
      "flux2_klein_9b",
    );

    expect(settings.override_profile).toBe(4.5);
  });

  it.each([{}, { negative_prompt: "Inherited unsupported negative" }])("omits negative prompts for Klein KV, including stale defaults (%j)", (negativeDefaults) => {
    const settings = buildFluxKleinImageSettings(
      { prompt: "A blue ceramic mug", negativePrompt: "blurry", modelKey: "flux-klein-9b::flux2_klein_9b_kv", count: 1, steps: 4, loras: [], advanced: {} },
      { prompt: "", image_prompt_type: "", video_prompt_type: "", resolution: "1024x1024", num_inference_steps: 4, activated_loras: [], loras_multipliers: "", ...negativeDefaults },
      { model_def: { no_negative_prompt: true } },
      "flux2_klein_9b_kv",
    );

    expect(settings).toMatchObject({ prompt: "A blue ceramic mug", resolution: "1024x1024", num_inference_steps: 4 });
    expect(settings).not.toHaveProperty("negative_prompt");
  });

  it("submits explicit Qwen Guidance and forces 1 for Lightning LoRAs", () => {
    const defaults = { image_mode: 1, image_prompt_type: "", video_prompt_type: "", prompt: "", negative_prompt: "", guidance_scale: 9, num_inference_steps: 30, activated_loras: [], loras_multipliers: "" };
    const standard = buildQwenImageSettings(
      { prompt: "Portrait", negativePrompt: "blurry", modelKey: "qwen-image", count: 1, steps: 30, guidanceScale: 4, loras: [], advanced: {} },
      defaults, {}, "qwen_image_2512_20B",
    );
    const lightning = buildQwenImageSettings(
      { prompt: "Portrait", negativePrompt: "blurry", modelKey: "qwen-image", count: 1, steps: 4, guidanceScale: 7, loras: [{ name: "Qwen-Lightning-4steps.safetensors", strength: 1 }], advanced: {} },
      defaults, {}, "qwen_image_2512_20B",
    );

    expect(standard.guidance_scale).toBe(4);
    expect(lightning).toMatchObject({ guidance_scale: 1, activated_loras: ["Qwen-Lightning-4steps.safetensors"] });
  });

  it("passes discovered solver and scheduler settings", () => {
    const defaults = { image_mode: 1, image_prompt_type: "", video_prompt_type: "", prompt: "", negative_prompt: "", guidance_scale: 4, num_inference_steps: 20, sample_solver: "euler", scheduler_type: "normal" };
    const settings = buildQwenImageSettings(
      { prompt: "Portrait", negativePrompt: "blurry", modelKey: "qwen-image", count: 1, steps: 20, guidanceScale: 4, sampleSolver: "dpm++", scheduler: "karras", loras: [], advanced: {} },
      defaults,
      { setting_values: { sample_solver: { choices: [["Euler", "euler"], ["DPM++", "dpm++"]] }, scheduler_type: { choices: [["Normal", "normal"], ["Karras", "karras"]] } } },
      "qwen_image_2512_20B",
    );

    expect(settings).toMatchObject({ sample_solver: "dpm++", scheduler_type: "karras" });
  });
});