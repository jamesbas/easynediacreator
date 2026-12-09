import type { ImageCreateRequest, ReferenceSelection } from "@/lib/requests";
import { getModels } from "@/lib/runtime/model-cache";
import type { ModelOption } from "@/lib/types";
import { buildFluxKleinImageSettings } from "@/lib/wan-gp/adapters/flux-klein-image";
import { buildFibo2ImageSettings } from "@/lib/wan-gp/adapters/fibo2-image";
import { buildKrea2ImageSettings } from "@/lib/wan-gp/adapters/krea2-image";
import { buildQwenImageSettings } from "@/lib/wan-gp/adapters/qwen-image";
import { getGenerationControls, validateGenerationControls } from "@/lib/wan-gp/generation-controls";
import { summarizeGenerationSettings } from "@/lib/wan-gp/generation-summary";
import { FLUX_KLEIN_IMAGE_PRESET, getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { assertReferenceImagesAllowed } from "@/lib/wan-gp/reference-images";
import { forceSingleOutput } from "@/lib/wan-gp/settings-builder";
import { admitJobs, type JobAdmission } from "./job-runner";
import { applyLoraAccelerationPreset, resolveLoraPreset, validateModelLoras } from "./lora-service";
import { resolveReferenceImagePaths } from "./reference-images";

/** One model snapshot and one resolved reference set, shared by every image prepared from it. */
export type ImageCreateContext = { model: ModelOption & { modelType: string }; references: string[] };

export async function resolveImageCreateContext(selection: { modelKey: string } & ReferenceSelection): Promise<ImageCreateContext> {
  const model = (await getModels()).find((candidate) => candidate.workflowType === "image-create" && candidate.key === selection.modelKey);
  if (!model?.modelType || model.availability !== "available") throw new Error("Selected image model is not available.");
  const references = await resolveReferenceImagePaths(selection);
  assertReferenceImagesAllowed(model, references.length);
  return { model: model as ImageCreateContext["model"], references };
}

/** Validates one request against the context and builds the exact WanGP settings, without touching the queue. */
export function prepareImageCreate({ model, references }: ImageCreateContext, request: ImageCreateRequest, options: { singleOutput?: boolean } = {}): JobAdmission {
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
  if (options.singleOutput) forceSingleOutput(settings, model.schema, model.defaults);
  return {
    job: { workflowType: "image-create", modelKey: request.modelKey, prompt: request.prompt, requestSnapshot: { workflowType: "image-create", request: normalizedRequest }, summary: summarizeGenerationSettings(model.displayName, settings) },
    modelType: model.modelType,
    settings,
  };
}

export async function createImage(request: ImageCreateRequest) {
  const context = await resolveImageCreateContext(request);
  const [job] = admitJobs([prepareImageCreate(context, request)]);
  return job;
}
