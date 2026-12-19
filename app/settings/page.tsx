import { CheckCircle2, CircleAlert, CircleX } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { CollapsibleSection } from "@/components/ui/collapsible-section";
import { RefreshModelsButton } from "@/components/settings/refresh-models-button";
import { ModelVisibilityControl } from "@/components/settings/model-visibility-control";
import { ModelSelectionControl } from "@/components/settings/model-selection-control";
import { DefaultLoraSetting } from "@/components/settings/default-lora-setting";
import { CharacterLibrary } from "@/components/settings/character-library";
import { LoraSuggestions } from "@/components/settings/linked-lora-editor";
import { LocationLibrary } from "@/components/settings/location-library";
import { LmStudioModelControl } from "@/components/settings/lm-studio-model-control";
import { PromptEngineControl } from "@/components/settings/prompt-engine-control";
import { config } from "@/lib/config";
import { characterSummaries, getAppPreferences, locationSummaries } from "@/lib/runtime/app-preferences";
import { getModels } from "@/lib/runtime/model-cache";
import { isPromptEnhancerConfigured } from "@/lib/prompt-enhancer/client";
import { getPromptEngineStatus } from "@/lib/prompt-enhancer/engine-status";
import type { WangpLlmState } from "@/lib/prompt-enhancer/engines";
import { getPinnedModel, isLmStudioConfigured, listModels } from "@/lib/prompt-enhancer/lm-studio";
import { getWanGpClient } from "@/lib/wan-gp";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const preferences = await getAppPreferences();
  const [lmStudioPinned, lmStudioCatalog, engineStatus, enhancerConfigured] = await Promise.all([getPinnedModel(), isLmStudioConfigured() ? listModels() : undefined, getPromptEngineStatus(), isPromptEnhancerConfigured()]);
  const usingWangp = engineStatus.engine.engine === "wangp";
  let connected = false;
  let version: string | undefined;
  let models = [] as Awaited<ReturnType<typeof getModels>>;
  let modelDiscoveryError: string | undefined;
  try {
    const status = await getWanGpClient().ping();
    connected = status.connected;
    version = status.version;
  } catch {}
  if (connected) {
    try {
      models = await getModels();
    } catch (error) {
      modelDiscoveryError = error instanceof Error ? error.message : "WanGP model discovery failed.";
    }
  }

  return (
    <>
      <PageHeader eyebrow="System" title="Settings" description="Review WanGP connectivity, approved models, and safe local defaults." action={<RefreshModelsButton />} />
      <CollapsibleSection title="System status" meta={connected ? "Connected" : "Offline"} bodyClassName="grid gap-px bg-[var(--line)] sm:grid-cols-2 lg:grid-cols-4">
        <StatusCell label="WanGP MCP" value={connected ? "Connected" : "Offline"} tone={connected ? "good" : "bad"} />
        <StatusCell label="WanGP version" value={version ?? "Unavailable"} />
        <StatusCell label="Client mode" value={config.WANGP_CLIENT_MODE === "fake" ? "Development fixture" : "Local WanGP"} />
        <StatusCell label="GPU concurrency" value={`${config.MAX_ACTIVE_GENERATION_JOBS} active`} />
        <StatusCell label="Prompt enhancer" value={!enhancerConfigured ? "Not configured" : usingWangp ? `WanGP: ${engineStatus.wangp.engine.engine}` : lmStudioPinned.id || "Loaded LM Studio model"} tone={enhancerConfigured ? "good" : undefined} />
        <StatusCell label={usingWangp ? "WanGP engine" : "LM Studio"} value={usingWangp ? wangpStateLabel(engineStatus.wangp.health.state) : config.LM_STUDIO_BASE_URL ?? "Set LM_STUDIO_BASE_URL"} />
      </CollapsibleSection>
      <CollapsibleSection title="Prompt enhancer" meta={usingWangp ? "WanGP's engine" : "LM Studio"} description="Choose the language model that enhances prompts and drafts image sequences: LM Studio, or WanGP's own engine running from your WanGP install.">
        <PromptEngineControl initialStatus={engineStatus} />
      </CollapsibleSection>
      {lmStudioCatalog && !usingWangp && <CollapsibleSection title="Prompt enhancer model" meta={lmStudioCatalog.ok ? `${lmStudioCatalog.models.length} available` : "Unavailable"} description="Choose the LM Studio model that enhances prompts and drafts image sequences. Automatic uses whichever model LM Studio currently has loaded.">
        <LmStudioModelControl initialModels={lmStudioCatalog.ok ? lmStudioCatalog.models : []} initialPinned={lmStudioPinned} initialError={lmStudioCatalog.ok ? undefined : lmStudioCatalog.detail} />
      </CollapsibleSection>}
      <CollapsibleSection title="Characters" meta={`${preferences.characters.length} saved`} description="Save a prompt and reference photographs for each recurring character, then pull them into any generation by name.">
        <LoraSuggestions names={[...new Set(models.flatMap((model) => model.loraCatalog.loras))].sort((a, b) => a.localeCompare(b))} />
        <CharacterLibrary initialCharacters={characterSummaries(preferences.characters)} />
      </CollapsibleSection>
      <CollapsibleSection title="Locations & objects" meta={`${preferences.locations.length} saved`} description="Save reusable places and things: a base description with its LoRA trigger, optional camera viewpoints that add framing and detail, linked LoRAs, and reference images.">
        <LocationLibrary initialLocations={locationSummaries(preferences.locations)} />
      </CollapsibleSection>
      {modelDiscoveryError && <section role="alert" className="mt-8 border-l-4 border-[var(--accent)] bg-[#fbe9e5] p-5"><h2 className="font-bold">Model discovery failed</h2><p className="mt-1 text-sm leading-6 text-[var(--muted)]">{modelDiscoveryError}</p></section>}
      <CollapsibleSection title="Dropdown models" meta={`${models.length} discovered`} description="Select the exact WanGP checkpoints that appear in each creation tab. Newly discovered available checkpoints are shown by default.">
        <ModelVisibilityControl models={models} />
      </CollapsibleSection>
      <CollapsibleSection title="Approved models" meta={`${models.length} checkpoint mappings`} bodyClassName="divide-y divide-[var(--line)]">
        {models.length ? models.map((model) => <ModelRow key={`${model.workflowType}-${model.key}`} model={model} defaultLoras={preferences.defaultLoras[`${model.workflowType}:${model.key}`] ?? []} />) : <p className="p-5 text-sm text-[var(--muted)]">Model discovery is unavailable. Confirm that WanGP MCP is running locally.</p>}
      </CollapsibleSection>
      <section className="mt-8 border-l-4 border-[var(--teal)] bg-[#e6f1ee] p-5"><h2 className="font-bold">Local processing</h2><p className="mt-1 text-sm leading-6 text-[var(--muted)]">Powered by WanGP by DeepBeepMeep. Prompts and media are processed by your locally hosted WanGP installation and outputs remain in its configured local folder.</p></section>
    </>
  );
}

function wangpStateLabel(state: WangpLlmState) {
  return { ready: "Loaded", failed: "Failed to load", loading: "Loading", starting: "Loading", stopped: "Loads on demand" }[state];
}

function StatusCell({ label, value, tone }: { label: string; value: string; tone?: "good" | "bad" }) {
  return <div className="bg-[var(--surface)] p-5"><p className="font-mono text-[0.68rem] uppercase text-[var(--muted)]">{label}</p><p className={`mt-2 font-bold ${tone === "good" ? "text-[var(--teal)]" : tone === "bad" ? "text-[var(--accent)]" : ""}`}>{value}</p></div>;
}

function ModelRow({ model, defaultLoras }: { model: Awaited<ReturnType<typeof getModels>>[number]; defaultLoras: { name: string; strength: number }[] }) {
  const Icon = model.availability === "available" ? CheckCircle2 : model.availability === "partial" ? CircleAlert : CircleX;
  const color = model.availability === "available" ? "text-[var(--teal)]" : model.availability === "partial" ? "text-[#9b7100]" : "text-[var(--accent)]";
  return <div className="flex items-start gap-4 p-4"><Icon aria-hidden="true" className={`mt-0.5 shrink-0 ${color}`} size={20} /><div className="min-w-0 flex-1"><p className="font-bold">{model.displayName}</p><p className="mt-1 font-mono text-[0.68rem] text-[var(--muted)]">{model.modelType ?? "No model selected"}</p><p className="mt-1 text-xs text-[var(--muted)]">{model.workflowType.replaceAll("-", " ")}{model.reason ? `: ${model.reason}` : ""}</p>{model.key === model.logicalKey && model.candidates.length > 1 && <ModelSelectionControl selectionKey={`${model.workflowType}:${model.logicalKey}`} modelType={model.modelType} candidates={model.candidates} />}<DefaultLoraSetting selectionKey={`${model.workflowType}:${model.key}`} catalog={model.loraCatalog} initialLoras={defaultLoras} /></div><span className={`font-mono text-[0.68rem] uppercase ${color}`}>{model.availability}{model.visible ? " · shown" : ""}</span></div>;
}