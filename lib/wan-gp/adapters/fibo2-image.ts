import type { ImageCreateRequest, ImageEditRequest } from "@/lib/requests";
import { applyLoraSettings, applySamplingSettings, setDiscoveredSetting } from "../settings-builder";

export function buildFibo2ImageSettings(request: ImageCreateRequest | ImageEditRequest, defaults: Record<string, unknown>, schema: Record<string, unknown>, modelType: string, sourcePath?: string, referencePaths: string[] = []) {
  if (Object.keys(request.advanced).length) throw new Error("The selected model does not allow these advanced settings.");
  const turbo = /turbo/i.test(modelType);
  const references = sourcePath ? [sourcePath, ...referencePaths] : referencePaths;
  if (turbo && ("count" in request || !references.length)) throw new Error("Fibo 2.0 Edit Turbo requires a source image. Use Dev for text-only generation.");
  if (references.length > 4) throw new Error("Fibo 2.0 accepts at most four ordered input images.");
  const resolution = request.resolution ?? (typeof defaults.resolution === "string" ? defaults.resolution : "1024x1024");
  if (resolution.split("x").some((value) => Number(value) % 16 !== 0)) throw new Error("Fibo 2.0 dimensions must be multiples of 16.");
  let prompt = request.prompt.trim();
  if (prompt.startsWith("{")) {
    try {
      prompt = JSON.stringify(JSON.parse(prompt));
    } catch {
      throw new Error("Fibo structured prompts must be valid JSON. Review the caption before generating.");
    }
  }
  const settings = { ...defaults };
  setDiscoveredSetting(settings, schema, defaults, modelType, ["prompt", "text_prompt", "instruction"], prompt, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["negative_prompt"], turbo ? "" : request.negativePrompt);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_mode"], 1);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_refs"], references, references.length > 0);
  // "I" respects the selected canvas; "KI" silently takes dimensions from the source.
  setDiscoveredSetting(settings, schema, defaults, modelType, ["video_prompt_type"], references.length ? "I" : "", true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_prompt_type"], "");
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_guide"], null);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_mask"], null);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["remove_background_images_ref"], 0);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["denoising_strength"], 1);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["masking_strength"], 1);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["prompt_enhancer"], "");
  setDiscoveredSetting(settings, schema, defaults, modelType, ["multi_prompts_gen_type"], "FG");
  setDiscoveredSetting(settings, schema, defaults, modelType, ["resolution", "size"], resolution, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["num_inference_steps", "steps"], request.steps, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["guidance_scale", "cfg_scale"], turbo ? 1 : request.guidanceScale, !turbo && request.guidanceScale !== undefined);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["seed"], request.seed);
  if ("count" in request) setDiscoveredSetting(settings, schema, defaults, modelType, ["batch_size", "count", "num_outputs"], request.count, true);
  applySamplingSettings(settings, schema, defaults, modelType, request);
  applyLoraSettings(settings, schema, defaults, modelType, request.loras);
  return settings;
}
