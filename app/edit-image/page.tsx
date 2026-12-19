import { PageHeader } from "@/components/ui/page-header";
import { ImageEditForm } from "@/components/forms/image-edit-form";
import { config } from "@/lib/config";
import { getModels } from "@/lib/runtime/model-cache";
import { getAppPreferences, characterSummaries, locationSummaries } from "@/lib/runtime/app-preferences";
import { getJob } from "@/lib/runtime/job-registry";
import { listOutputs, publicAsset } from "@/lib/runtime/output-registry";
import { getGenerationControls } from "@/lib/wan-gp/generation-controls";
import { getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { lockedGuidanceScale } from "@/lib/wan-gp/image-guidance";
import { referenceImageLimit } from "@/lib/wan-gp/reference-images";
import { isPromptEnhancerConfigured } from "@/lib/prompt-enhancer/client";
import { getFaceSwapKind } from "@/lib/face-swap-preset";
import { inpaintingMode } from "@/lib/wan-gp/image-mask";
import { supportsNegativePrompt } from "@/lib/wan-gp/settings-builder";

export const dynamic = "force-dynamic";
export default async function EditImagePage({ searchParams }: { searchParams: Promise<{ source?: string; fromJob?: string }> }) {
  const preferences = await getAppPreferences();
  let discovered: Awaited<ReturnType<typeof getModels>> = [];
  try { discovered = await getModels(); } catch {}
  const models = discovered.filter((model) => model.workflowType === "image-edit" && model.visible).map((model) => ({ key: model.key, logicalKey: model.logicalKey, displayName: model.displayName, availability: model.availability, capabilities: model.capabilities, supportsNegativePrompt: supportsNegativePrompt(model.schema, model.defaults), faceSwapKind: getFaceSwapKind(model), supportsMask: Boolean(inpaintingMode(model.schema)), maxReferenceImages: model.maxReferenceImages, maxReferenceImagesWithSource: referenceImageLimit(model, true), lockedGuidance: model.logicalKey === "fibo2-edit" ? lockedGuidanceScale(model.logicalKey, model.modelType) : undefined, controls: getGenerationControls(model.schema, model.defaults, { workflow: "image", fallbackResolutions: getImageFallbackResolutions(model.logicalKey), fallbackResolution: typeof model.defaults.resolution === "string" ? model.defaults.resolution : "1024x1024" }), loraCatalog: model.loraCatalog, defaultLoras: preferences.defaultLoras[`image-edit:${model.key}`] ?? preferences.defaultLoras[`image-edit:${model.logicalKey}`] ?? [] }));
  const assets = listOutputs().filter((asset) => asset.type === "image").map(publicAsset).map(({ id, filename, contentUrl }) => ({ id, filename, contentUrl }));
  const { source, fromJob } = await searchParams;
  const snapshot = fromJob ? getJob(fromJob)?.requestSnapshot : undefined;
  const initialRequest = snapshot?.workflowType === "image-edit" ? snapshot.request : undefined;
  return <><PageHeader eyebrow="Image Studio" title="Edit an image" description="Upload an image or choose an output, then describe the change you want." /><ImageEditForm models={models} assets={assets} characters={characterSummaries(preferences.characters)} locations={locationSummaries(preferences.locations)} defaultModel={config.DEFAULT_IMAGE_EDIT_MODEL} promptEnhancerEnabled={await isPromptEnhancerConfigured()} initialAssetId={assets.some((asset) => asset.id === source) ? source : undefined} initialRequest={initialRequest} /></>;
}