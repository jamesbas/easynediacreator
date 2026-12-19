"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterSummary } from "@/lib/character-prompt";
import { findSequencePromptIssues, SEQUENCE_DEFAULT_IMAGES, SEQUENCE_MIN_IMAGES } from "@/lib/image-sequence";
import { matchLinkedLoras, type LinkedLora, type LocationSummary } from "@/lib/location-prompt";
import { DEFAULT_NEGATIVE_PROMPT, type ImageCreateRequest } from "@/lib/requests";
import type { LoraAccelerationPreset, LoraCatalog } from "@/lib/types";
import type { GenerationControls } from "@/lib/wan-gp/generation-controls";
import { hasGuidanceOneMarker } from "@/lib/wan-gp/image-guidance";
import { EnhancePromptButton } from "./enhance-prompt-button";
import { FiboPromptHelp } from "./fibo-prompt-help";
import { ImageSequenceEditor, type SequenceSummaryItem } from "./image-sequence-editor";
import { InsertCharacterButton } from "./insert-character-button";
import { InsertLocationButton } from "./insert-location-button";
import { LoraSelector, readLoraSelections, selectableLoraItems } from "./lora-selector";
import { chooseLocationReferences, countReferenceSelection, emptyReferenceSelection, ReferenceImagePicker, selectedCharacterReferenceIds, selectedLocationReferenceIds, uploadReferenceImage, type ReferenceAssetOption, type ReferenceSelectionState } from "./reference-image-picker";

type FormModel = { key: string; logicalKey: string; displayName: string; availability: string; reason?: string; supportsNegativePrompt: boolean; controls: GenerationControls; lockedGuidance?: number; maxReferenceImages?: number; loraCatalog: LoraCatalog; defaultLoras: { name: string; strength: number }[] };
type Mode = "single" | "sequence";
/** What a draft was written for. Any change here makes the draft stale; settings changes do not. */
type DraftInputs = { concept: string; imageCount: number; modelKey: string; references: string; locationId: string };
/** `viewpoints` names the location viewpoint the planner chose for each frame, when a location was given. */
type SequenceDraft = { prompts: string[]; viewpoints?: string[]; inputs: DraftInputs; writerModel?: string };

function sameDraftInputs(a: DraftInputs | undefined, b: DraftInputs | undefined) {
  return Boolean(a && b) && a!.concept === b!.concept && a!.imageCount === b!.imageCount && a!.modelKey === b!.modelKey && a!.references === b!.references && a!.locationId === b!.locationId;
}

export function ImageCreateForm({ models, assets, characters, locations = [], defaultModel, promptEnhancerEnabled, sequenceLimit, maxQueuedJobs, initialRequest }: { models: FormModel[]; assets: ReferenceAssetOption[]; characters: CharacterSummary[]; locations?: LocationSummary[]; defaultModel: string; promptEnhancerEnabled: boolean; sequenceLimit: number; maxQueuedJobs: number; initialRequest?: ImageCreateRequest }) {
  const router = useRouter();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const reusableModel = models.find((model) => model.key === initialRequest?.modelKey && model.availability === "available");
  const [mode, setMode] = useState<Mode>("single");
  const [prompt, setPrompt] = useState(initialRequest?.prompt ?? "");
  const [modelKey, setModelKey] = useState(reusableModel?.key ?? models.find((model) => model.key === defaultModel && model.availability === "available")?.key ?? models.find((model) => model.availability === "available")?.key ?? "");
  const selected = models.find((model) => model.key === modelKey);
  const [resolution, setResolution] = useState((reusableModel ? initialRequest?.resolution : undefined) ?? selected?.controls.defaultResolution ?? "");
  const [seed, setSeed] = useState(initialRequest?.seed?.toString() ?? "");
  const [guidanceScale, setGuidanceScale] = useState(reusableModel ? initialRequest?.guidanceScale ?? reusableModel.controls.guidance?.defaultValue ?? 1 : selected?.controls.guidance?.defaultValue ?? 1);
  const [steps, setSteps] = useState(reusableModel ? initialRequest?.steps ?? reusableModel.controls.steps.defaultValue : selected?.controls.steps.defaultValue ?? 20);
  const [sampleSolver, setSampleSolver] = useState(reusableModel ? initialRequest?.sampleSolver ?? reusableModel.controls.defaultSolver ?? "" : selected?.controls.defaultSolver ?? "");
  const [scheduler, setScheduler] = useState(reusableModel ? initialRequest?.scheduler ?? reusableModel.controls.defaultScheduler ?? "" : selected?.controls.defaultScheduler ?? "");
  const [preset, setPreset] = useState<LoraAccelerationPreset | undefined>(() => reusableModel?.loraCatalog.accelerationPresets?.find((candidate) => candidate.id === initialRequest?.loraPresetId));
  const previousRecipeValues = useRef({ steps: reusableModel ? initialRequest?.steps ?? reusableModel.controls.steps.defaultValue : selected?.controls.steps.defaultValue ?? 20, guidance: reusableModel ? initialRequest?.guidanceScale ?? reusableModel.controls.guidance?.defaultValue ?? 1 : selected?.controls.guidance?.defaultValue ?? 1 });
  const [selectedLoras, setSelectedLoras] = useState<{ name: string; strength: number }[]>(initialRequest?.loras ?? []);
  const selectedLoraNames = selectedLoras.map((lora) => lora.name);
  const [reuseSelections, setReuseSelections] = useState(Boolean(reusableModel));
  const [references, setReferences] = useState<ReferenceSelectionState>(emptyReferenceSelection);
  const uploadedReferences = useRef(new Map<string, string>());
  const sharedLocationImagesOnly = mode === "sequence";
  const referenceCount = countReferenceSelection(references, characters, locations, sharedLocationImagesOnly);
  const locationReferenceIds = selectedLocationReferenceIds(references.locations, locations, sharedLocationImagesOnly);
  const lockedGuidance = preset?.settings.guidanceScale ?? selected?.lockedGuidance ?? (selected?.logicalKey === "qwen-image" && hasGuidanceOneMarker(selectedLoraNames) ? 1 : undefined);
  const guidanceLocked = lockedGuidance !== undefined;
  const effectiveGuidance = lockedGuidance ?? guidanceScale;
  const effectiveSolver = preset?.settings.sampleSolver ?? sampleSolver;
  const effectiveSteps = preset?.settings.numInferenceSteps ?? steps;
  /** One upload per picked file, so enhancing or drafting before submitting does not send it twice. */
  const storedReferenceIds = useCallback(async (picked: ReferenceSelectionState["files"]) => Promise.all(picked.map(async (reference) => {
    const cached = uploadedReferences.current.get(reference.id);
    if (cached) return cached;
    const uploadId = await uploadReferenceImage(reference.file);
    uploadedReferences.current.set(reference.id, uploadId);
    return uploadId;
  })), []);
  const [loraRequest, setLoraRequest] = useState<{ id: number; loras: LinkedLora[] }>();
  const requestLoras = (linked: LinkedLora[]) => setLoraRequest((current) => ({ id: (current?.id ?? 0) + 1, loras: linked }));
  const loraNames = selected?.loraCatalog.supported ? selectableLoraItems(selected.loraCatalog).map((item) => item.filename) : [];
  const [error, setError] = useState(initialRequest && !reusableModel ? "The saved model is no longer available. Choose another model before submitting." : "");
  const [submitting, setSubmitting] = useState(false);
  const referenceCapableModels = models.filter((model) => model.maxReferenceImages);
  const referenceLimit = selected?.maxReferenceImages ?? Math.max(0, ...referenceCapableModels.map((model) => model.maxReferenceImages ?? 0));
  const referencesUnavailable = !referenceCapableModels.length ? "No installed model accepts reference images." : !selected?.maxReferenceImages ? `${selected?.displayName ?? "This model"} renders from text alone. Choose ${referenceCapableModels.map((model) => model.displayName).join(" or ")} to use reference images.` : undefined;

  // Image sequence state.
  const sequenceAvailable = sequenceLimit >= SEQUENCE_MIN_IMAGES;
  const [concept, setConcept] = useState("");
  const [imageCount, setImageCount] = useState(Math.min(SEQUENCE_DEFAULT_IMAGES, Math.max(SEQUENCE_MIN_IMAGES, sequenceLimit)));
  const [draft, setDraft] = useState<SequenceDraft>();
  const [draftEdited, setDraftEdited] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [sequenceLocationId, setSequenceLocationId] = useState("");
  const sequenceLocation = locations.find((location) => location.id === sequenceLocationId);
  const draftRequest = useRef(0);
  const submission = useRef<{ id: string; payload: string }>(undefined);
  const characterReferenceIds = selectedCharacterReferenceIds(references, characters);
  const currentInputs: DraftInputs = { concept: concept.trim(), imageCount, modelKey, references: JSON.stringify([references.files.map((file) => file.id), references.assetIds, characterReferenceIds, locationReferenceIds]), locationId: sequenceLocation?.id ?? "" };
  const latestInputs = useRef(currentInputs);
  useEffect(() => { latestInputs.current = currentInputs; });
  const stale = Boolean(draft) && !sameDraftInputs(draft?.inputs, currentInputs);
  const fiboShape = selected?.logicalKey === "fibo2" ? (referenceCount ? "edit" : "scene") : undefined;
  const sequenceIssues = draft ? findSequencePromptIssues(draft.prompts, { fibo: fiboShape }) : [];
  const canApprove = mode === "sequence" && Boolean(draft) && !stale && !drafting && !sequenceIssues.length && Boolean(modelKey);
  const sequenceSummary: SequenceSummaryItem[] = [
    { label: "Model", value: selected?.displayName ?? "None selected" },
    { label: "Resolution", value: resolution || "Model default" },
    { label: "Steps", value: String(effectiveSteps) },
    ...(selected?.controls.guidance ? [{ label: "Guidance", value: String(effectiveGuidance) }] : []),
    ...(preset ? [{ label: "Acceleration", value: preset.label }] : []),
    ...(sequenceLocation ? [{ label: "Location", value: sequenceLocation.name }] : []),
    { label: "LoRAs", value: selectedLoras.length ? selectedLoras.map((lora) => `${lora.name} (${lora.strength})`).join(", ") : "None" },
    { label: "References", value: referenceCount ? `${referenceCount} image${referenceCount === 1 ? "" : "s"}` : "None" },
    { label: "Seed", value: seed ? `${seed} on every image` : "Random" },
  ];

  async function draftPrompts() {
    if (draft && draftEdited && !window.confirm("Replace your edited prompts with a new draft?")) return;
    const requestId = ++draftRequest.current;
    const inputs = currentInputs;
    setDrafting(true); setError("");
    try {
      const referenceUploadIds = await storedReferenceIds(references.files);
      const response = await fetch("/api/prompt/image-sequence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ concept: inputs.concept, imageCount: inputs.imageCount, modelKey: inputs.modelKey, referenceUploadIds, referenceAssetIds: references.assetIds, characterReferenceIds, locationReferenceIds, locationId: inputs.locationId || undefined }) });
      const result = await response.json();
      if (requestId !== draftRequest.current) return;
      if (!response.ok) throw new Error(result.error ?? "The sequence could not be drafted.");
      // A reply for inputs the user has since changed would be a draft of something else.
      if (!sameDraftInputs(inputs, latestInputs.current)) { setError("The concept, image count, model, location or references changed while drafting. Draft again to match them."); return; }
      setDraft({ prompts: result.prompts, viewpoints: result.viewpoints, inputs, writerModel: result.model });
      setDraftEdited(false);
    } catch (caught) {
      if (requestId === draftRequest.current) setError(caught instanceof Error ? caught.message : "The sequence could not be drafted.");
    } finally {
      if (requestId === draftRequest.current) setDrafting(false);
    }
  }

  function editDraft(update: (prompts: string[]) => string[]) {
    setDraft((current) => current && { ...current, prompts: update([...current.prompts]) });
    setDraftEdited(true);
  }

  function moveFrame(index: number, direction: -1 | 1) {
    const swap = (items: string[]) => { const next = [...items]; [next[index], next[index + direction]] = [next[index + direction], next[index]]; return next; };
    setDraft((current) => current && { ...current, prompts: swap(current.prompts), viewpoints: current.viewpoints && swap(current.viewpoints) });
    setDraftEdited(true);
  }

  /** A sequence location brings its linked LoRAs and, when they fit, its shared reference images. */
  function chooseSequenceLocation(id: string) {
    setSequenceLocationId(id);
    const location = locations.find((candidate) => candidate.id === id);
    if (!location) return;
    const loras = matchLinkedLoras(location.loras, loraNames);
    if (loras.length) requestLoras(loras);
    const alreadyOn = references.locations.some((choice) => choice.locationId === id);
    if (location.references.length && !referencesUnavailable && !alreadyOn && referenceCount + location.references.length <= referenceLimit) setReferences((current) => ({ ...current, locations: chooseLocationReferences(current.locations, { locationId: id }) }));
  }

  function sharedSettings(data: FormData, referenceUploadIds: string[]) {
    return { negativePrompt: selected?.supportsNegativePrompt ? data.get("negativePrompt") : "", modelKey, resolution: data.get("resolution") || undefined, steps, guidanceScale: selected?.controls.guidance ? effectiveGuidance : undefined, sampleSolver: sampleSolver || undefined, scheduler: scheduler || undefined, loraPresetId: data.get("loraPresetId") || undefined, seed: data.get("seed") ? Number(data.get("seed")) : undefined, loras: readLoraSelections(data), referenceUploadIds, referenceAssetIds: references.assetIds, characterReferenceIds, locationReferenceIds, advanced: {} };
  }

  async function approveSequence(data: FormData) {
    if (!draft || !canApprove) return;
    const settings = sharedSettings(data, await storedReferenceIds(references.files));
    const prompts = draft.prompts;
    const payload = JSON.stringify({ settings, prompts });
    // The same approval keeps its ID, so a resend after a lost reply cannot queue the sequence twice.
    if (submission.current?.payload !== payload) submission.current = { id: crypto.randomUUID(), payload };
    const response = await fetch("/api/jobs/image-create-batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ submissionId: submission.current.id, settings, prompts }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "The sequence could not be queued.");
    router.push(`/jobs?batch=${result.batchId}`);
  }

  return (
    <form className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]" onSubmit={async (event) => {
      event.preventDefault();
      if (submitting || (mode === "sequence" && !canApprove)) return;
      setError(""); setSubmitting(true);
      const data = new FormData(event.currentTarget);
      try {
        if (mode === "sequence") { await approveSequence(data); return; }
        const referenceUploadIds = await storedReferenceIds(references.files);
        const response = await fetch("/api/jobs/image-create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...sharedSettings(data, referenceUploadIds), prompt: data.get("prompt"), count: Number(data.get("count")) }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Generation could not be started.");
        router.push(`/jobs?focus=${result.job.id}`);
      } catch (submissionError) {
        setError(submissionError instanceof Error ? submissionError.message : "Generation could not be started.");
        setSubmitting(false);
      }
    }}>
      <div className="space-y-6">
        <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
          <div role="radiogroup" aria-label="Create mode" className="mb-5 inline-flex rounded-md border border-[var(--line)] bg-white p-1">
            {([["single", "Single image"], ["sequence", "Image sequence"]] as const).map(([value, label]) => <button key={value} type="button" role="radio" aria-checked={mode === value} disabled={value === "sequence" && !sequenceAvailable} onClick={() => { setMode(value); setError(""); }} className={`min-h-9 rounded px-3 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-50 ${mode === value ? "bg-[var(--teal)] text-white" : "hover:bg-[#eef1ec]"}`}>{label}</button>)}
          </div>
          {!sequenceAvailable && <p className="-mt-3 mb-4 text-xs text-[var(--muted)]">Image sequence is unavailable: the job queue holds {maxQueuedJobs} job{maxQueuedJobs === 1 ? "" : "s"}, and a sequence needs room for at least {SEQUENCE_MIN_IMAGES}. Raise MAX_QUEUED_JOBS to use it.</p>}
          {mode === "single" ? <>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3"><label htmlFor="prompt" className="block text-sm font-bold">Prompt</label><span className="flex flex-wrap items-center gap-2"><EnhancePromptButton enabled={promptEnhancerEnabled} prompt={prompt} context={{ workflowType: "image-create", modelKey, referenceCount }} prepareImages={async () => ({ referenceUploadIds: await storedReferenceIds(references.files), referenceAssetIds: references.assetIds, characterReferenceIds, locationReferenceIds })} onChange={setPrompt} onError={setError} /><InsertCharacterButton characters={characters} prompt={prompt} textarea={promptRef} loraNames={loraNames} onAddLoras={requestLoras} onInsert={(value) => { setError(""); setPrompt(value); }} onOverflow={setError} />{locations.length > 0 && <InsertLocationButton locations={locations} prompt={prompt} textarea={promptRef} loraNames={loraNames} referencesUnavailable={referencesUnavailable} onInsert={(value) => { setError(""); setPrompt(value); }} onOverflow={setError} onAddLoras={requestLoras} onAttachReferences={(locationId, viewpointId) => setReferences((current) => ({ ...current, locations: chooseLocationReferences(current.locations, { locationId, viewpointId }) }))} />}</span></div>
            <textarea ref={promptRef} id="prompt" name="prompt" required maxLength={4000} rows={9} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe the image, subject, setting, light, and visual treatment..." className="w-full resize-y rounded-md border border-[#b8beb7] bg-white p-4 text-base leading-7 outline-none focus:border-[var(--teal)] focus:ring-2 focus:ring-[#b5d9d3]" />
          </> : <ImageSequenceEditor concept={concept} onConceptChange={setConcept} imageCount={imageCount} onImageCountChange={setImageCount} limit={sequenceLimit} enhancerEnabled={promptEnhancerEnabled} characters={characters} loraNames={loraNames} onAddLoras={requestLoras} onError={setError} locations={locations} locationId={sequenceLocation?.id ?? ""} onLocationChange={chooseSequenceLocation} prompts={draft?.prompts} viewpoints={draft?.viewpoints} stale={stale} drafting={drafting} draftDisabledReason={!promptEnhancerEnabled ? "No prompt engine is configured." : !modelKey ? "Choose an available model first." : undefined} issues={sequenceIssues} summary={sequenceSummary} writerModel={draft?.writerModel} onDraft={draftPrompts} onPromptChange={(index, value) => editDraft((prompts) => { prompts[index] = value; return prompts; })} onMove={moveFrame} />}
          {selected?.logicalKey === "fibo2" && <FiboPromptHelp editing={referenceCount > 0} />}
          <label htmlFor="negative-prompt" className="mb-2 mt-5 block text-sm font-bold">Negative prompt</label>
          <textarea key={selected?.logicalKey === "fibo2" ? "fibo" : "other"} id="negative-prompt" name="negativePrompt" maxLength={4000} rows={4} disabled={!selected?.supportsNegativePrompt} defaultValue={initialRequest?.negativePrompt ?? (selected?.logicalKey === "fibo2" ? "" : DEFAULT_NEGATIVE_PROMPT)} className="w-full resize-y rounded-md border border-[#b8beb7] bg-white p-4 text-sm leading-6 outline-none focus:border-[var(--teal)] focus:ring-2 focus:ring-[#b5d9d3]" />
          {selected && !selected.supportsNegativePrompt && <p className="mt-2 text-xs text-[var(--muted)]">This model does not support negative prompts.</p>}
          {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--accent)]">{error}</p>}
        </section>
        <ReferenceImagePicker assets={assets} characters={characters} locations={locations} sharedLocationImagesOnly={sharedLocationImagesOnly} selection={references} onChange={setReferences} limit={referenceLimit || 1} disabledReason={referencesUnavailable} />
      </div>
      <aside className="space-y-5 border border-[var(--line)] bg-[var(--surface)] p-5">
        <Field label="Model"><select value={modelKey} onChange={(event) => { const next = models.find((model) => model.key === event.target.value); setModelKey(event.target.value); setResolution(next?.controls.defaultResolution ?? ""); setGuidanceScale(next?.controls.guidance?.defaultValue ?? 1); setSteps(next?.controls.steps.defaultValue ?? 20); setSampleSolver(next?.controls.defaultSolver ?? ""); setScheduler(next?.controls.defaultScheduler ?? ""); setPreset(undefined); setSelectedLoras([]); setReuseSelections(false); }} required className="control"><option value="" disabled>No model available</option>{models.map((model) => <option key={model.key} value={model.key} disabled={model.availability !== "available" || (referenceCount > 0 && !model.maxReferenceImages)}>{model.displayName}{model.availability !== "available" ? ` (${model.availability})` : ""}</option>)}</select></Field>
        {referenceCount > 0 && !selected?.maxReferenceImages && <p className="-mt-3 text-[0.68rem] leading-4 text-[var(--accent)]">This model renders from text alone. Remove the references or choose a reference-capable model.</p>}
        {selected?.reason && <p className="text-xs leading-5 text-[var(--accent)]">{selected.reason}</p>}
        <Field label="Resolution"><select name="resolution" value={resolution} onChange={(event) => setResolution(event.target.value)} className="control">{(selected?.controls.resolutions ?? [{ label: "1024x1024", value: "1024x1024" }]).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Field>
        {mode === "single" && <Field label="Outputs"><input className="control" name="count" type="number" min="1" max="4" defaultValue={initialRequest?.count ?? 1} /></Field>}
        <Field label="Steps"><input className="control" name="steps" type="number" min={selected?.controls.steps.min ?? 1} max={selected?.controls.steps.max ?? 200} step={selected?.controls.steps.step ?? 1} value={effectiveSteps} disabled={preset?.settings.numInferenceSteps !== undefined} onChange={(event) => setSteps(Number(event.target.value))} required /></Field>
        {selected?.controls.guidance && <Field label="Guidance (CFG)"><input className="control" name="guidanceScale" type="number" min={selected.controls.guidance.min} max={selected.controls.guidance.max} step={selected.controls.guidance.step} value={effectiveGuidance} disabled={guidanceLocked} onChange={(event) => setGuidanceScale(Number(event.target.value))} required /></Field>}
        {selected?.controls.guidance && guidanceLocked && <p className="-mt-3 text-[0.68rem] leading-4 text-[var(--muted)]">Fixed at {lockedGuidance} for this model&apos;s distilled inference.</p>}
        <LoraSelector key={modelKey} catalog={selected?.loraCatalog ?? { supported: false, loras: [], reason: "Select a model first." }} initialLoras={reuseSelections ? initialRequest?.loras : selected?.defaultLoras} initialPresetId={reuseSelections ? initialRequest?.loraPresetId : undefined} requestedLoras={loraRequest} onSelectionChange={setSelectedLoras} onPresetChange={(next) => { if (next) { previousRecipeValues.current = { steps, guidance: guidanceScale }; setPreset(next); } else { setPreset(undefined); setSteps(previousRecipeValues.current.steps); setGuidanceScale(previousRecipeValues.current.guidance); } }} />
        <details className="border-t border-[var(--line)] pt-4"><summary className="cursor-pointer text-sm font-bold">Advanced</summary><div className="mt-4 space-y-4">
          {selected?.controls.solvers.length ? <Field label="Solver"><select className="control" value={effectiveSolver} disabled={preset?.settings.sampleSolver !== undefined} onChange={(event) => setSampleSolver(event.target.value)}><option value="">Model default</option>{preset?.settings.sampleSolver && !selected.controls.solvers.some((choice) => choice.value === preset.settings.sampleSolver) && <option value={preset.settings.sampleSolver}>{preset.settings.sampleSolver}</option>}{selected.controls.solvers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Field> : null}
          {selected?.controls.schedulers.length ? <Field label="Scheduler"><select className="control" value={scheduler} onChange={(event) => setScheduler(event.target.value)}><option value="">Model default</option>{selected.controls.schedulers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Field> : null}
          <Field label="Seed"><input className="control" name="seed" type="number" min="0" max="2147483647" placeholder="Random" value={seed} onChange={(event) => setSeed(event.target.value)} /></Field>
          {mode === "sequence" && <p className="-mt-2 text-[0.68rem] leading-4 text-[var(--muted)]">A seed is copied to every image; leave it blank for WanGP&apos;s default.</p>}
        </div></details>
        {mode === "single"
          ? <button type="submit" disabled={submitting || !modelKey} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-5 font-bold text-white hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"><Sparkles aria-hidden="true" size={18} />{submitting ? "Submitting..." : "Generate image"}</button>
          : <button type="submit" disabled={submitting || !canApprove} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-5 font-bold text-white hover:bg-[var(--accent-strong)] disabled:cursor-not-allowed disabled:opacity-50"><Sparkles aria-hidden="true" size={18} />{submitting ? "Queueing..." : `Generate ${draft?.prompts.length ?? imageCount} images`}</button>}
        {mode === "sequence" && !draft && <p className="-mt-2 text-[0.68rem] leading-4 text-[var(--muted)]">Draft and review the prompts first. Nothing is generated until you approve.</p>}
      </aside>
      <style jsx>{`.control{width:100%;min-height:44px;border:1px solid #b8beb7;border-radius:6px;background:#fff;padding:0 12px;outline:none}.control:focus{border-color:var(--teal);box-shadow:0 0 0 2px #b5d9d3}`}</style>
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="block"><span className="mb-2 block text-sm font-bold">{label}</span>{children}</label>; }
