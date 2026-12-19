import { PageHeader } from "@/components/ui/page-header";
import { ImageCreateForm } from "@/components/forms/image-create-form";
import { config } from "@/lib/config";
import { getModels } from "@/lib/runtime/model-cache";
import { getAppPreferences, characterSummaries, locationSummaries } from "@/lib/runtime/app-preferences";
import { getJob } from "@/lib/runtime/job-registry";
import { listOutputs, publicAsset } from "@/lib/runtime/output-registry";
import { FLUX_KLEIN_IMAGE_PRESET, getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { lockedGuidanceScale } from "@/lib/wan-gp/image-guidance";
import { getGenerationControls } from "@/lib/wan-gp/generation-controls";
import { supportsNegativePrompt } from "@/lib/wan-gp/settings-builder";
import { isPromptEnhancerConfigured } from "@/lib/prompt-enhancer/client";
import { sequenceImageLimit } from "@/lib/image-sequence";

export const dynamic = "force-dynamic";
export default async function CreateImagePage({ searchParams }: { searchParams: Promise<{ fromJob?: string }> }) {
  const preferences = await getAppPreferences();
  let discovered: Awaited<ReturnType<typeof getModels>> = [];
  try { discovered = await getModels(); } catch {}
  const models = discovered.filter((model) => model.workflowType === "image-create" && model.visible).map((model) => {
    const fluxPreset = model.logicalKey === "flux-klein-9b" ? FLUX_KLEIN_IMAGE_PRESET : undefined;
    const controlDefaults = fluxPreset ? { ...model.defaults, resolution: fluxPreset.defaultResolution, num_inference_steps: fluxPreset.defaultSteps } : model.defaults;
    const controls = getGenerationControls(model.schema, controlDefaults, { workflow: "image", fallbackResolutions: getImageFallbackResolutions(model.logicalKey), fallbackResolution: fluxPreset?.defaultResolution ?? (typeof model.defaults.resolution === "string" ? model.defaults.resolution : "1024x1024") });
    return {
      key: model.key,
      logicalKey: model.logicalKey,
      displayName: model.displayName,
      availability: model.availability,
      reason: model.reason,
      controls,
      supportsNegativePrompt: supportsNegativePrompt(model.schema, model.defaults),
      lockedGuidance: lockedGuidanceScale(model.logicalKey, model.modelType, model.displayName, model.defaults.type, model.defaults.sample_solver, model.defaults.activated_loras),
      maxReferenceImages: model.maxReferenceImages,
      loraCatalog: model.loraCatalog,
      defaultLoras: preferences.defaultLoras[`image-create:${model.key}`] ?? preferences.defaultLoras[`image-create:${model.logicalKey}`] ?? [],
    };
  });
  const assets = listOutputs().filter((asset) => asset.type === "image").map(publicAsset).map(({ id, filename, contentUrl }) => ({ id, filename, contentUrl }));
  const { fromJob } = await searchParams;
  const snapshot = fromJob ? getJob(fromJob)?.requestSnapshot : undefined;
  const initialRequest = snapshot?.workflowType === "image-create" ? snapshot.request : undefined;
  return <><PageHeader eyebrow="Image Studio" title="Create an image" description="Shape a new image from your prompt using an approved local model, or plan an ordered sequence of images from one concept." /><ImageCreateForm models={models} assets={assets} characters={characterSummaries(preferences.characters)} locations={locationSummaries(preferences.locations)} defaultModel={config.DEFAULT_IMAGE_CREATE_MODEL} promptEnhancerEnabled={await isPromptEnhancerConfigured()} sequenceLimit={sequenceImageLimit(config.MAX_QUEUED_JOBS)} maxQueuedJobs={config.MAX_QUEUED_JOBS} initialRequest={initialRequest} /></>;
}