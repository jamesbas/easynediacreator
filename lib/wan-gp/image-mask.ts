import { setDiscoveredSetting } from "./settings-builder";

export function inpaintingMode(schema: Record<string, unknown>): string | undefined {
  const definition = schema.model_def;
  const mode = definition && typeof definition === "object" && "inpaint_video_prompt_type" in definition ? definition.inpaint_video_prompt_type : undefined;
  return typeof mode === "string" && /^[A-Z]+$/.test(mode) && mode.includes("V") && mode.includes("A") ? mode : undefined;
}

export function applyImageMaskSettings(settings: Record<string, unknown>, defaults: Record<string, unknown>, schema: Record<string, unknown>, modelType: string, sourcePath: string, maskPath: string, referencePaths: string[]) {
  const mode = inpaintingMode(schema);
  if (!mode) throw new Error("The installed WanGP model does not advertise a supported image inpainting mode. Refresh models or update WanGP.");
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_mode"], 2, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_guide"], sourcePath, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_mask"], maskPath, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["image_refs"], referencePaths, true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["video_prompt_type"], [...new Set(`${mode}${referencePaths.length ? "I" : ""}`)].join(""), true);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["denoising_strength"], 1);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["masking_strength"], 1);
  setDiscoveredSetting(settings, schema, defaults, modelType, ["mask_expand"], 0);
}
