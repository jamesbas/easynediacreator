import type { ImageEditRequest } from "@/lib/requests";
import { FACE_SWAP_LORAS, faceSwapPrompt, getFaceSwapKind, KREA_FACE_SWAP_PROMPT } from "@/lib/face-swap-preset";
import { createJob } from "@/lib/runtime/job-registry";
import { getModels } from "@/lib/runtime/model-cache";
import { getOutput } from "@/lib/runtime/output-registry";
import { getUpload } from "@/lib/uploads/storage";
import { SHARPEN_UNBLUR_LORA } from "@/lib/sharpen-unblur-preset";
import { buildFluxKleinEditSettings } from "@/lib/wan-gp/adapters/flux-klein-edit";
import { buildFibo2ImageSettings } from "@/lib/wan-gp/adapters/fibo2-image";
import { buildKrea2ImageEditSettings } from "@/lib/wan-gp/adapters/krea2-image-edit";
import { buildQwenImageEditSettings } from "@/lib/wan-gp/adapters/qwen-image-edit";
import { getGenerationControls, validateGenerationControls } from "@/lib/wan-gp/generation-controls";
import { summarizeGenerationSettings } from "@/lib/wan-gp/generation-summary";
import { getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { assertReferenceImagesAllowed } from "@/lib/wan-gp/reference-images";
import { supportsTextToImage } from "@/lib/wan-gp/text-to-image";
import { enqueueJob } from "./job-runner";
import { applyLoraAccelerationPreset, resolveLoraPreset, validateModelLoras } from "./lora-service";
import { resolveReferenceImagePaths } from "./reference-images";
import { resolveSourceMask } from "./image-mask-service";

export async function editImage(request: ImageEditRequest) {
  const model = (await getModels()).find((candidate) => candidate.workflowType === "image-edit" && candidate.key === request.modelKey);
  if (!model?.modelType || model.availability !== "available") throw new Error("Selected image-edit model is not available.");
  const sourceId = request.sourceUploadId ?? request.sourceAssetId;
  const source = request.sourceUploadId ? getUpload(request.sourceUploadId)?.path : request.sourceAssetId ? getOutput(request.sourceAssetId)?.path : undefined;
  if (sourceId && !source) throw new Error("Source image could not be found.");
  if (!sourceId && !supportsTextToImage(model)) throw new Error(`${model.displayName} requires a source image.`);
  if (request.sourceAssetId && getOutput(request.sourceAssetId)?.type !== "image") throw new Error("Choose an image output as the source.");
  const referencePaths = await resolveReferenceImagePaths(request);
  assertReferenceImagesAllowed(model, referencePaths.length, Boolean(source));
  const swapKind = getFaceSwapKind(model);
  if (request.faceSwap) {
    if (!swapKind) throw new Error("Face swap requires Qwen 2511 Edit or Krea Turbo Identity Edit v2.");
    if (!source || referencePaths.length !== 1) throw new Error("Face swap requires a source and exactly one identity reference.");
    if (request.loras.length || request.loraPresetId) throw new Error("Face swap cannot be combined with additional LoRAs or acceleration presets.");
  }
  if (request.faceSwap && swapKind === "qwen") {
    const faceLora = FACE_SWAP_LORAS[1].name.toLocaleLowerCase();
    if (!model.loraCatalog.supported || !model.loraCatalog.loras.some((name) => name.toLocaleLowerCase() === faceLora)) throw new Error(`Face swap requires '${FACE_SWAP_LORAS[1].name}' in the Qwen LoRA catalog.`);
  }
  if (request.maskUploadId && (!request.faceSwap || !swapKind)) throw new Error("Masks are supported only for eligible face-swap models.");
  const maskPath = request.maskUploadId ? await resolveSourceMask(request.maskUploadId, request) : undefined;
  if (request.sharpenUnblur) {
    const requiredLora = SHARPEN_UNBLUR_LORA.name.toLocaleLowerCase();
    if (request.faceSwap || request.loras.length || request.loraPresetId) throw new Error("Sharpen and Unblur cannot be combined with Face Swap, acceleration presets, or other LoRAs.");
    if (model.logicalKey !== "qwen-image-edit") throw new Error("Sharpen and Unblur requires Qwen Image Edit.");
    if (!model.loraCatalog.supported || !model.loraCatalog.loras.some((name) => name.toLocaleLowerCase() === requiredLora)) throw new Error(`Sharpen and Unblur requires '${SHARPEN_UNBLUR_LORA.name}' in the Qwen LoRA catalog.`);
  }
  const normalizedRequest = { ...request, prompt: request.faceSwap ? swapKind === "krea" ? KREA_FACE_SWAP_PROMPT : faceSwapPrompt(request.faceSwapGender) : request.prompt, loras: validateModelLoras(request.loras, model.loraCatalog) };
  const controls = getGenerationControls(model.schema, model.defaults, { workflow: "image", fallbackResolutions: getImageFallbackResolutions(model.logicalKey), fallbackResolution: typeof model.defaults.resolution === "string" ? model.defaults.resolution : "1024x1024" });
  validateGenerationControls(normalizedRequest, controls);
  const preset = resolveLoraPreset(request.loraPresetId, normalizedRequest.loras, model.loraCatalog, model.modelType, "image-edit");
  const settings = model.logicalKey === "qwen-image-edit"
    ? buildQwenImageEditSettings(normalizedRequest, model.defaults, model.schema, model.modelType, source, referencePaths, maskPath)
    : model.logicalKey === "fibo2-edit"
      ? buildFibo2ImageSettings(normalizedRequest, model.defaults, model.schema, model.modelType, source, referencePaths)
    : model.logicalKey === "krea-2-edit"
      ? buildKrea2ImageEditSettings(normalizedRequest, model.defaults, model.schema, model.modelType, source, referencePaths, maskPath)
      : buildFluxKleinEditSettings(normalizedRequest, model.defaults, model.schema, model.modelType, source);
  applyLoraAccelerationPreset(settings, preset, normalizedRequest.loras);
  if (request.sharpenUnblur) {
    settings.activated_loras = [SHARPEN_UNBLUR_LORA.name];
    settings.loras_multipliers = `${SHARPEN_UNBLUR_LORA.strength}`;
  }
  const job = createJob({ workflowType: "image-edit", modelKey: request.modelKey, prompt: normalizedRequest.prompt, requestSnapshot: { workflowType: "image-edit", request: normalizedRequest }, summary: summarizeGenerationSettings(model.displayName, settings) });
  enqueueJob({ jobId: job.id, modelType: model.modelType, settings });
  return job;
}