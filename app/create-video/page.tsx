import { PageHeader } from "@/components/ui/page-header";
import { VideoCreateForm } from "@/components/forms/video-create-form";
import { config } from "@/lib/config";
import { getModels } from "@/lib/runtime/model-cache";
import { getAppPreferences, characterSummaries } from "@/lib/runtime/app-preferences";
import { getJob } from "@/lib/runtime/job-registry";
import { getModelSelections } from "@/lib/runtime/model-preferences";
import { listOutputs, publicAsset } from "@/lib/runtime/output-registry";
import { getGenerationControls } from "@/lib/wan-gp/generation-controls";
import { getVideoFallbackResolutions } from "@/lib/wan-gp/video-presets";
import { requiresVideoStartFrame } from "@/lib/wan-gp/video-inputs";
import { isPromptEnhancerConfigured } from "@/lib/prompt-enhancer/client";

export const dynamic = "force-dynamic";
export default async function CreateVideoPage({ searchParams }: { searchParams: Promise<{ start?: string; fromJob?: string }> }) {
  const preferences = await getAppPreferences();
  const selections = await getModelSelections();
  // The legacy `ltx-2` mapping still owns whatever default LoRAs were saved
  // against it; it belongs to the LTX checkpoint that mapping resolves to, not
  // to whichever model happens to sort first now that H3 is the default.
  const legacyLtxModelType = selections["video-create:ltx-2"];
  let discovered: Awaited<ReturnType<typeof getModels>> = [];
  try { discovered = await getModels(); } catch {}
  const models = discovered.filter((model) => model.workflowType === "video-create" && model.visible).map((model) => {
    const defaultResolution = typeof model.defaults.resolution === "string" ? model.defaults.resolution : "1280x720";
    const sourceStrength = model.defaults.input_video_strength ?? model.defaults.source_strength ?? model.defaults.denoising_strength;
    return { key: model.key, displayName: model.displayName, availability: model.availability, controls: getGenerationControls(model.schema, model.defaults, { workflow: "video", fallbackResolutions: getVideoFallbackResolutions(model.modelType ?? model.key, defaultResolution), fallbackResolution: defaultResolution }), defaultSourceStrength: typeof sourceStrength === "number" ? sourceStrength : 0.85, supportsSourceStrength: typeof sourceStrength === "number", supportsNegativePrompt: Object.hasOwn(model.defaults, "negative_prompt"), supportsStartFrame: model.capabilities.includes("start-frame"), requiresStartFrame: requiresVideoStartFrame(model), supportsEndFrame: model.capabilities.includes("end-frame"), maxReferenceImages: model.maxReferenceImages ?? 0, loraCatalog: model.loraCatalog, defaultLoras: preferences.defaultLoras[`video-create:${model.key}`] ?? (model.modelType && model.modelType === legacyLtxModelType ? preferences.defaultLoras["video-create:ltx-2"] ?? [] : []) };
  });
  const assets = listOutputs().filter((asset) => asset.type === "image").map(publicAsset).map(({ id, filename, contentUrl }) => ({ id, filename, contentUrl }));
  const { start, fromJob } = await searchParams;
  const snapshot = fromJob ? getJob(fromJob)?.requestSnapshot : undefined;
  const initialRequest = snapshot?.workflowType === "video-create" ? snapshot.request : undefined;
  const defaultModel = models.some((model) => model.key === config.DEFAULT_VIDEO_MODEL) ? config.DEFAULT_VIDEO_MODEL : models[0]?.key ?? "";
  return <><PageHeader eyebrow="Motion Studio" title="Create a video" description="Generate from text or animate images with any locally available WanGP video model." /><VideoCreateForm models={models} assets={assets} defaultModel={defaultModel} characters={characterSummaries(preferences.characters)} promptEnhancerEnabled={await isPromptEnhancerConfigured()} initialStartId={assets.some((asset) => asset.id === start) ? start : undefined} initialRequest={initialRequest} /></>;
}