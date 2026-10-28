import type { ImageCreateRequest } from "@/lib/requests";
import { createJob } from "@/lib/runtime/job-registry";
import { getModels } from "@/lib/runtime/model-cache";
import { buildFluxKleinImageSettings } from "@/lib/wan-gp/adapters/flux-klein-image";
import { buildFibo2ImageSettings } from "@/lib/wan-gp/adapters/fibo2-image";
import { buildKrea2ImageSettings } from "@/lib/wan-gp/adapters/krea2-image";
import { buildQwenImageSettings } from "@/lib/wan-gp/adapters/qwen-image";
import { getGenerationControls, validateGenerationControls } from "@/lib/wan-gp/generation-controls";
import { summarizeGenerationSettings } from "@/lib/wan-gp/generation-summary";
import { FLUX_KLEIN_IMAGE_PRESET, getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { assertReferenceImagesAllowed } from "@/lib/wan-gp/reference-images";
import { enqueueJob } from "./job-runner";
import { applyLoraAccelerationPreset, resolveLoraPreset, validateModelLoras } from "./lora-service";
import { resolveReferenceImagePaths } from "./reference-images";

export async function createImage(request: ImageCreateRequest) {
  const model = (await getModels()).find((candidate) => candidate.workflowType === "image-create" && candidate.key === request.modelKey);
  if (!model?.modelType || model.availability !== "available") throw new Error("Selected image model is not available.");
  const references = await resolveReferenceImagePaths(request);
  assertReferenceImagesAllowed(model, references.length);
  const normalizedRequest = { ...request, loras: validateModelLoras(request.loras, model.loraCatalog) };
  const fluxPreset = model.logicalKey === "flux-klein-9b" ? FLUX_KLEIN_IMAGE_PRESET : undefined;
  const controlDefaults = fluxPreset ? { ...model.defaults, resolution: fluxPreset.defaultResolution, num_inference_steps: fluxPreset.defaultSteps } : model.defaults;
  const controls = getGenerationControls(model.schema, controlDefaults, { workflow: "image", fallbackResolutions: getImageFallbackResolutions(model.logicalKey), fallbackResolution: fluxPreset?.defaultResolution ?? (typeof model.defaults.resolution === "string" ? model.defaults.resolution : "1024x1024") });
  validateGenerationControls(normalizedRequest, controls);
  const preset = resolveLoraPreset(request.loraPresetId, normalizedRequest.loras, model.loraCatalog, model.modelType, "image-create");
  const settings = model.logicalKey === "qwen-image"
    ? buildQwenImageSettings(normalizedRequest, model.defaults, model.schema, model.modelType, references)
    : model.logicalKey === "fibo2"
      ? buildFibo2ImageSettings(normalizedRequest, model.defaults, model.schema, model.modelType, undefined, references)
    : model.logicalKey === "krea-2"
      ? buildKrea2ImageSettings(normalizedRequest, model.defaults, model.schema, model.modelType)
      : buildFluxKleinImageSettings(normalizedRequest, model.defaults, model.schema, model.modelType, references);
  applyLoraAccelerationPreset(settings, preset, normalizedRequest.loras);
  const job = createJob({ workflowType: "image-create", modelKey: request.modelKey, prompt: request.prompt, requestSnapshot: { workflowType: "image-create", request: normalizedRequest }, summary: summarizeGenerationSettings(model.displayName, settings) });
  enqueueJob({ jobId: job.id, modelType: model.modelType, settings });
  return job;
}