"use client";

import { Clapperboard, ImagePlus } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { CharacterSummary } from "@/lib/character-prompt";
import type { LinkedLora } from "@/lib/location-prompt";
import { DEFAULT_NEGATIVE_PROMPT, type VideoCreateRequest } from "@/lib/requests";
import type { LoraCatalog } from "@/lib/types";
import type { GenerationControls } from "@/lib/wan-gp/generation-controls";
import { EnhancePromptButton } from "./enhance-prompt-button";
import { InsertCharacterButton } from "./insert-character-button";
import { LoraSelector, readLoraSelections, selectableLoraItems } from "./lora-selector";
import { countReferenceSelection, emptyReferenceSelection, ReferenceImagePicker, selectedCharacterReferenceIds, uploadReferenceImage, type ReferenceSelectionState } from "./reference-image-picker";

type FormModel = {
  key: string;
  displayName: string;
  availability: string;
  controls: GenerationControls;
  defaultSourceStrength: number;
  supportsSourceStrength: boolean;
  supportsNegativePrompt: boolean;
  supportsStartFrame: boolean;
  requiresStartFrame: boolean;
  supportsEndFrame: boolean;
  maxReferenceImages: number;
  loraCatalog: LoraCatalog;
  defaultLoras: { name: string; strength: number }[];
};
type AssetOption = { id: string; filename: string; contentUrl: string };
type PickedImage = { file?: File; uploadId?: string; assetId?: string; preview?: string };

export function VideoCreateForm({ models, assets, defaultModel, characters, promptEnhancerEnabled, initialStartId, initialRequest }: { models: FormModel[]; assets: AssetOption[]; defaultModel: string; characters: CharacterSummary[]; promptEnhancerEnabled: boolean; initialStartId?: string; initialRequest?: VideoCreateRequest }) {
  const router = useRouter();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const reusableModel = models.find((model) => model.key === initialRequest?.modelKey && model.availability === "available")
    ?? (initialRequest?.modelKey === "ltx-2" ? models.find((model) => model.key.toLowerCase().startsWith("ltx2") && model.availability === "available") : undefined);
  const [modelKey, setModelKey] = useState(reusableModel?.key ?? models.find((model) => model.key === defaultModel && model.availability === "available")?.key ?? models.find((model) => model.availability === "available")?.key ?? "");
  const selected = models.find((model) => model.key === modelKey);
  const [prompt, setPrompt] = useState(initialRequest?.prompt ?? "");
  const [start, setStart] = useState<PickedImage>({ uploadId: initialRequest?.startUploadId, assetId: initialRequest?.startAssetId ?? initialStartId });
  const [end, setEnd] = useState<PickedImage>({ uploadId: initialRequest?.endUploadId, assetId: initialRequest?.endAssetId });
  const [error, setError] = useState(initialRequest && !reusableModel ? "The saved model is no longer available. Choose another model before submitting." : "");
  const [submitting, setSubmitting] = useState(false);
  const [sourceStrength, setSourceStrength] = useState(reusableModel ? initialRequest?.sourceStrength ?? reusableModel.defaultSourceStrength : selected?.defaultSourceStrength ?? 0.85);
  const [durationSeconds, setDurationSeconds] = useState(reusableModel ? initialRequest?.durationSeconds ?? reusableModel.controls.duration?.defaultValue ?? 15 : selected?.controls.duration?.defaultValue ?? 15);
  const [fps, setFps] = useState(reusableModel ? initialRequest?.fps ?? reusableModel.controls.fps?.defaultValue ?? 24 : selected?.controls.fps?.defaultValue ?? 24);
  const [steps, setSteps] = useState(reusableModel ? initialRequest?.steps ?? reusableModel.controls.steps.defaultValue : selected?.controls.steps.defaultValue ?? 8);
  const [guidanceScale, setGuidanceScale] = useState(reusableModel ? initialRequest?.guidanceScale ?? reusableModel.controls.guidance?.defaultValue : selected?.controls.guidance?.defaultValue);
  const [sampleSolver, setSampleSolver] = useState(reusableModel ? initialRequest?.sampleSolver ?? reusableModel.controls.defaultSolver ?? "" : selected?.controls.defaultSolver ?? "");
  const [scheduler, setScheduler] = useState(reusableModel ? initialRequest?.scheduler ?? reusableModel.controls.defaultScheduler ?? "" : selected?.controls.defaultScheduler ?? "");
  const [reuseSelections, setReuseSelections] = useState(Boolean(reusableModel));
  const [references, setReferences] = useState<ReferenceSelectionState>(emptyReferenceSelection);
  const uploadedReferences = useRef(new Map<string, string>());
  const referenceLimit = selected?.maxReferenceImages ?? 0;
  const referenceCount = countReferenceSelection(references, characters);
  const [loraRequest, setLoraRequest] = useState<{ id: number; loras: LinkedLora[] }>();
  const loraNames = selected?.loraCatalog.supported ? selectableLoraItems(selected.loraCatalog).map((item) => item.filename) : [];

  async function upload(file?: File) {
    if (!file) return undefined;
    const body = new FormData(); body.set("image", file);
    const response = await fetch("/api/uploads/image", { method: "POST", body });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.upload.id as string;
  }

  /** Uploads a picked frame once and keeps the handle, so submitting reuses it. */
  async function storedUploadId(picked: PickedImage, keep: (next: PickedImage) => void) {
    if (picked.uploadId || !picked.file) return picked.uploadId;
    const uploadId = await upload(picked.file);
    keep({ ...picked, file: undefined, uploadId });
    return uploadId;
  }

  async function storedReferenceIds() {
    return Promise.all(references.files.map(async (reference) => {
      const cached = uploadedReferences.current.get(reference.id);
      if (cached) return cached;
      const uploadId = await uploadReferenceImage(reference.file);
      uploadedReferences.current.set(reference.id, uploadId);
      return uploadId;
    }));
  }

  async function prepareEnhanceImages() {
    const startUploadId = selected?.supportsStartFrame ? await storedUploadId(start, setStart) : undefined;
    const endUploadId = selected?.supportsEndFrame ? await storedUploadId(end, setEnd) : undefined;
    return {
      startUploadId,
      startAssetId: selected?.supportsStartFrame && !startUploadId ? start.assetId : undefined,
      endUploadId,
      endAssetId: selected?.supportsEndFrame && !endUploadId ? end.assetId : undefined,
      referenceUploadIds: referenceLimit ? await storedReferenceIds() : [],
      referenceAssetIds: referenceLimit ? references.assetIds : [],
      characterReferenceIds: referenceLimit ? selectedCharacterReferenceIds(references, characters) : [],
    };
  }

  return <form className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]" onSubmit={async (event) => {
    event.preventDefault(); const form = event.currentTarget; setError(""); setSubmitting(true);
    try {
      const startUploadId = await upload(start.file) ?? start.uploadId;
      const endUploadId = await upload(end.file) ?? end.uploadId;
      const referenceUploadIds = referenceLimit ? await storedReferenceIds() : [];
      const data = new FormData(form);
      const response = await fetch("/api/jobs/video-create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startUploadId: selected?.supportsStartFrame ? startUploadId : undefined,
          startAssetId: selected?.supportsStartFrame && !startUploadId ? start.assetId : undefined,
          endUploadId: selected?.supportsEndFrame ? endUploadId : undefined,
          endAssetId: selected?.supportsEndFrame && !endUploadId ? end.assetId : undefined,
          referenceUploadIds,
          referenceAssetIds: referenceLimit ? references.assetIds : [],
          characterReferenceIds: referenceLimit ? selectedCharacterReferenceIds(references, characters) : [],
          prompt: data.get("prompt"),
          negativePrompt: selected?.supportsNegativePrompt ? data.get("negativePrompt") : undefined,
          modelKey,
          resolution: data.get("resolution") || undefined,
          durationSeconds,
          fps: selected?.controls.fps ? fps : undefined,
          sourceStrength: selected?.supportsSourceStrength && selected.supportsStartFrame ? Number(data.get("sourceStrength")) : undefined,
          steps,
          guidanceScale,
          sampleSolver: sampleSolver || undefined,
          scheduler: scheduler || undefined,
          loraPresetId: data.get("loraPresetId") || undefined,
          seed: data.get("seed") ? Number(data.get("seed")) : undefined,
          loras: readLoraSelections(data),
          advanced: {},
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      router.push(`/jobs?focus=${result.job.id}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Video generation could not be started."); setSubmitting(false);
    }
  }}>
    <div className="space-y-6">
      <section className="grid gap-4 border border-[var(--line)] bg-[var(--surface)] p-5 sm:grid-cols-2 sm:p-7">
        <ImagePicker label="Start image" required={selected?.requiresStartFrame} value={start} onChange={setStart} assets={assets} disabled={!selected?.supportsStartFrame} />
        <ImagePicker label="End image" value={end} onChange={setEnd} assets={assets} disabled={!selected?.supportsEndFrame} />
        {referenceLimit > 0 && !selected?.requiresStartFrame && <p className="text-xs leading-5 text-[var(--muted)] sm:col-span-2">Start and end images are optional. You can generate using only reference images below.</p>}
      </section>
      <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3"><label htmlFor="video-prompt" className="block text-sm font-bold">Video prompt</label><span className="flex flex-wrap items-center gap-2"><EnhancePromptButton enabled={promptEnhancerEnabled} prompt={prompt} context={{ workflowType: "video-create", modelKey, durationSeconds, hasStartFrame: Boolean(selected?.supportsStartFrame && (start.file ?? start.uploadId ?? start.assetId)), hasEndFrame: Boolean(selected?.supportsEndFrame && (end.file ?? end.uploadId ?? end.assetId)), referenceCount: referenceLimit ? referenceCount : 0 }} prepareImages={prepareEnhanceImages} onChange={setPrompt} onError={setError} /><InsertCharacterButton characters={characters} prompt={prompt} textarea={promptRef} loraNames={loraNames} onAddLoras={(loras) => setLoraRequest((current) => ({ id: (current?.id ?? 0) + 1, loras }))} onInsert={(value) => { setError(""); setPrompt(value); }} onOverflow={setError} /></span></div>
        <textarea ref={promptRef} id="video-prompt" name="prompt" required rows={7} maxLength={4000} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe motion, camera movement, pacing, and what changes in the scene..." className="w-full rounded-md border border-[#b8beb7] bg-white p-4 leading-7 outline-none focus:border-[var(--teal)]" />
        {selected?.supportsNegativePrompt ? <><label htmlFor="video-negative-prompt" className="mb-2 mt-5 block text-sm font-bold">Negative prompt</label><textarea id="video-negative-prompt" name="negativePrompt" rows={4} maxLength={4000} defaultValue={initialRequest?.negativePrompt ?? DEFAULT_NEGATIVE_PROMPT} className="w-full rounded-md border border-[#b8beb7] bg-white p-4 text-sm leading-6 outline-none focus:border-[var(--teal)]" /></> : null}
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--accent)]">{error}</p>}
      </section>
      {referenceLimit > 0 && <ReferenceImagePicker assets={assets} characters={characters} selection={references} onChange={setReferences} limit={referenceLimit} description="People, objects, or styles the model should carry into the clip. They are not keyframes — describe what each one contributes in the prompt." />}
    </div>
    <aside className="space-y-5 border border-[var(--line)] bg-[var(--surface)] p-5">
      <Control label="Video model"><select value={modelKey} onChange={(event) => { const next = models.find((model) => model.key === event.target.value); setModelKey(event.target.value); if (!next?.supportsStartFrame) setStart({}); if (!next?.supportsEndFrame) setEnd({}); if (!next?.maxReferenceImages) setReferences(emptyReferenceSelection); setSourceStrength(next?.defaultSourceStrength ?? 0.85); setDurationSeconds(next?.controls.duration?.defaultValue ?? 15); setFps(next?.controls.fps?.defaultValue ?? 24); setSteps(next?.controls.steps.defaultValue ?? 8); setGuidanceScale(next?.controls.guidance?.defaultValue); setSampleSolver(next?.controls.defaultSolver ?? ""); setScheduler(next?.controls.defaultScheduler ?? ""); setReuseSelections(false); }} className="control"><option value="" disabled>No model available</option>{models.map((model) => <option key={model.key} value={model.key} disabled={model.availability !== "available"}>{model.displayName}</option>)}</select></Control>
      <Control label="Duration"><input className="control" name="duration" type="number" min={selected?.controls.duration?.min ?? 1} max={selected?.controls.duration?.max ?? 20} step={selected?.controls.duration?.step ?? 1} value={durationSeconds} onChange={(event) => setDurationSeconds(Number(event.target.value))} required /></Control>
      <Control label="Resolution"><select key={`resolution-${modelKey}`} name="resolution" defaultValue={reuseSelections ? initialRequest?.resolution ?? selected?.controls.defaultResolution : selected?.controls.defaultResolution} className="control">{(selected?.controls.resolutions ?? [{ label: "1280x720", value: "1280x720" }]).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Control>
      {selected?.supportsSourceStrength && selected.supportsStartFrame ? <label className="block"><span className="mb-2 flex items-center justify-between gap-3 text-sm font-bold"><span>Start image / source strength</span><output htmlFor="source-strength">{sourceStrength.toFixed(2)}</output></span><input id="source-strength" aria-label="Start image / source strength" className="w-full accent-[var(--teal)]" name="sourceStrength" type="range" min="0" max="1" step="0.05" value={sourceStrength} onChange={(event) => setSourceStrength(Number(event.target.value))} /></label> : null}
      <Control label="Steps"><input className="control" name="steps" type="number" min={selected?.controls.steps.min ?? 1} max={selected?.controls.steps.max ?? 200} step={selected?.controls.steps.step ?? 1} value={steps} onChange={(event) => setSteps(Number(event.target.value))} required /></Control>
      {selected?.controls.guidance && guidanceScale !== undefined ? <Control label="Guidance (CFG)"><input className="control" name="guidanceScale" type="number" min={selected.controls.guidance.min} max={selected.controls.guidance.max} step={selected.controls.guidance.step} value={guidanceScale} onChange={(event) => setGuidanceScale(Number(event.target.value))} required /></Control> : null}
      <LoraSelector key={modelKey} catalog={selected?.loraCatalog ?? { supported: false, loras: [], reason: "Select a model first." }} initialLoras={reuseSelections ? initialRequest?.loras : selected?.defaultLoras} initialPresetId={reuseSelections ? initialRequest?.loraPresetId : undefined} requestedLoras={loraRequest} />
      <details className="border-t border-[var(--line)] pt-4"><summary className="cursor-pointer text-sm font-bold">Advanced</summary><div className="mt-4 space-y-4">
        {selected?.controls.fps ? <Control label="Frames per second"><input className="control" name="fps" type="number" min={selected.controls.fps.min} max={selected.controls.fps.max} step={selected.controls.fps.step} value={fps} onChange={(event) => setFps(Number(event.target.value))} required /></Control> : null}
        {selected?.controls.solvers.length ? <Control label="Solver"><select className="control" value={sampleSolver} onChange={(event) => setSampleSolver(event.target.value)}><option value="">Model default</option>{selected.controls.solvers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Control> : null}
        {selected?.controls.schedulers.length ? <Control label="Scheduler"><select className="control" value={scheduler} onChange={(event) => setScheduler(event.target.value)}><option value="">Model default</option>{selected.controls.schedulers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></Control> : null}
        <Control label="Seed"><input className="control" name="seed" type="number" min="0" max="2147483647" placeholder="Random" defaultValue={initialRequest?.seed} /></Control>
      </div></details>
      <button disabled={submitting || !modelKey || Boolean(selected?.requiresStartFrame && !start.file && !start.uploadId && !start.assetId)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-5 font-bold text-white disabled:opacity-50"><Clapperboard size={18} />{submitting ? "Submitting..." : "Generate video"}</button>
    </aside>
    <style jsx>{`.control{width:100%;min-height:44px;border:1px solid #b8beb7;border-radius:6px;background:#fff;padding:0 12px}`}</style>
  </form>;
}

function Control({ label, children }: { label: string; children: React.ReactNode }) { return <label className="block"><span className="mb-2 block text-sm font-bold">{label}</span>{children}</label>; }

function ImagePicker({ label, required, disabled, value, onChange, assets }: { label: string; required?: boolean; disabled?: boolean; value: PickedImage; onChange: (value: PickedImage) => void; assets: AssetOption[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedAsset = assets.find((asset) => asset.id === value.assetId);
  const preview = value.preview ?? (value.uploadId ? `/api/uploads/${value.uploadId}/content` : selectedAsset?.contentUrl);
  return <fieldset disabled={disabled} className="min-w-0 disabled:opacity-45"><legend className="mb-2 text-sm font-bold">{label}{required ? " *" : !disabled ? " (optional)" : ""}</legend><label className="relative flex aspect-[4/3] cursor-pointer items-center justify-center overflow-hidden border border-dashed border-[#9ca69d] bg-[#f6f4ee] text-center">{preview ? <Image src={preview} alt={`${label} preview`} fill sizes="50vw" className="object-contain" unoptimized /> : <span><ImagePlus className="mx-auto mb-2 text-[var(--teal)]" /><span className="text-xs font-semibold">Choose image</span></span>}<input ref={inputRef} aria-label={label} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; onChange(file ? { file, preview: URL.createObjectURL(file) } : {}); }} /></label>{assets.length > 0 && <select aria-label={`${label} from outputs`} value={value.assetId ?? ""} onChange={(event) => onChange(event.target.value ? { assetId: event.target.value } : {})} className="mt-2 min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-xs"><option value="">Or select an output</option>{assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.filename}</option>)}</select>}{(value.file || value.uploadId || value.assetId) && <button type="button" onClick={() => { if (value.preview) URL.revokeObjectURL(value.preview); if (inputRef.current) inputRef.current.value = ""; onChange({}); }} className="mt-2 text-xs font-semibold text-[var(--teal)]">Remove {label.toLowerCase()}</button>}{disabled && <p className="mt-2 text-xs text-[var(--muted)]">Not supported by this model.</p>}</fieldset>;
}