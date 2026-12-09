"use client";

import { ImagePlus, Paintbrush, Sparkles, Trash2, Upload, UserRoundCheck } from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FACE_SWAP_LORAS, faceSwapPrompt, FACE_SWAP_STEPS, KREA_FACE_SWAP_PROMPT, type FaceSwapKind } from "@/lib/face-swap-preset";
import { CHARACTER_GENDERS, type CharacterGender, type CharacterSummary } from "@/lib/character-prompt";
import type { LinkedLora, LocationSummary } from "@/lib/location-prompt";
import { DEFAULT_NEGATIVE_PROMPT, type ImageEditRequest } from "@/lib/requests";
import { SHARPEN_UNBLUR_LORA, SHARPEN_UNBLUR_PROMPT } from "@/lib/sharpen-unblur-preset";
import type { LoraAccelerationPreset, LoraCatalog } from "@/lib/types";
import type { GenerationControls } from "@/lib/wan-gp/generation-controls";
import { supportsTextToImage } from "@/lib/wan-gp/text-to-image";
import { EnhancePromptButton } from "./enhance-prompt-button";
import { FiboPromptHelp } from "./fibo-prompt-help";
import { InsertCharacterButton } from "./insert-character-button";
import { InsertLocationButton } from "./insert-location-button";
import { LoraSelector, readLoraSelections, selectableLoraItems } from "./lora-selector";
import { chooseLocationReferences, LocationReferenceRows, selectedLocationReferenceIds, type LocationReferenceChoice } from "./reference-image-picker";
import { FaceMaskEditor } from "./face-mask-editor";
import type { MaskSupport } from "@/lib/wan-gp/client";

/** `maxReferenceImages` is the total `image_refs` budget; on Krea 2 the edited frame takes one of those slots. */
type FormModel = { key: string; logicalKey: string; displayName: string; availability: string; capabilities: string[]; supportsNegativePrompt: boolean; faceSwapKind?: FaceSwapKind; supportsMask?: boolean; maxReferenceImages?: number; maxReferenceImagesWithSource?: number; lockedGuidance?: number; controls: GenerationControls; loraCatalog: LoraCatalog; defaultLoras: { name: string; strength: number }[] };
type AssetOption = { id: string; filename: string; contentUrl: string };
type ReferenceFile = { id: string; file: File; preview: string };
type SourceMask = { preview: string; blob?: Blob; uploadId?: string };
const MAX_BATCH_SOURCES = 10;

async function uploadImage(file: File) {
  const body = new FormData();
  body.set("image", file);
  const response = await fetch("/api/uploads/image", { method: "POST", body });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Image upload failed.");
  return String(result.upload.id);
}

export function ImageEditForm({ models, assets, characters, locations = [], defaultModel, promptEnhancerEnabled, initialAssetId, initialRequest }: { models: FormModel[]; assets: AssetOption[]; characters: CharacterSummary[]; locations?: LocationSummary[]; defaultModel: string; promptEnhancerEnabled: boolean; initialAssetId?: string; initialRequest?: ImageEditRequest }) {
  const router = useRouter();
  const previewUrls = useRef(new Set<string>());
  const uploadedFiles = useRef(new Map<string, string>());
  const uploadedMasks = useRef(new Map<string, string>());
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const previousPrompt = useRef("");
  const previousSteps = useRef(20);
  const [sourceFiles, setSourceFiles] = useState<ReferenceFile[]>([]);
  const [sourceUploadId, setSourceUploadId] = useState(initialRequest?.sourceUploadId ?? "");
  const [sourceAssetId, setSourceAssetId] = useState(initialRequest?.sourceAssetId ?? initialAssetId ?? "");
  const [skipSource, setSkipSource] = useState(Boolean(initialRequest && !initialRequest.sourceUploadId && !initialRequest.sourceAssetId));
  const [referenceFiles, setReferenceFiles] = useState<ReferenceFile[]>([]);
  const [referenceUploadIds, setReferenceUploadIds] = useState<string[]>(initialRequest?.referenceUploadIds ?? []);
  const [referenceAssetIds, setReferenceAssetIds] = useState<string[]>(initialRequest?.referenceAssetIds ?? []);
  const [referenceOutputsOpen, setReferenceOutputsOpen] = useState(Boolean(initialRequest?.referenceAssetIds?.length));
  const [characterIds, setCharacterIds] = useState<string[]>(() => characters.filter((character) => character.references.some((reference) => initialRequest?.characterReferenceIds?.includes(reference.id))).map((character) => character.id));
  const [faceSwapReferenceId, setFaceSwapReferenceId] = useState(() => (initialRequest?.faceSwap ? initialRequest.characterReferenceIds?.[0] ?? "" : ""));
  const [locationChoices, setLocationChoices] = useState<LocationReferenceChoice[]>(() => {
    const ids = new Set(initialRequest?.locationReferenceIds ?? []);
    return locations.flatMap((location) => {
      const viewpoint = location.viewpoints.find((candidate) => candidate.references.some((reference) => ids.has(reference.id)));
      return viewpoint || location.references.some((reference) => ids.has(reference.id)) ? [{ locationId: location.id, viewpointId: viewpoint?.id }] : [];
    });
  });
  const [loraRequest, setLoraRequest] = useState<{ id: number; loras: LinkedLora[] }>();
  const [faceSwapGender, setFaceSwapGender] = useState<CharacterGender>(initialRequest?.faceSwapGender ?? "female");
  const reusableModel = models.find((model) => model.key === initialRequest?.modelKey && model.availability === "available");
  const [modelKey, setModelKey] = useState(reusableModel?.key ?? models.find((model) => model.key === defaultModel && model.availability === "available")?.key ?? models.find((model) => model.availability === "available")?.key ?? "");
  const selected = models.find((model) => model.key === modelKey);
  const [faceSwap, setFaceSwap] = useState(Boolean(reusableModel && initialRequest?.faceSwap));
  const [batchFaceSwap, setBatchFaceSwap] = useState(false);
  const [masks, setMasks] = useState<Record<string, SourceMask>>(() => {
    const sourceId = initialRequest?.sourceUploadId ?? initialRequest?.sourceAssetId;
    return initialRequest?.maskUploadId && sourceId ? { [sourceId]: { uploadId: initialRequest.maskUploadId, preview: `/api/uploads/${initialRequest.maskUploadId}/content` } } : {};
  });
  const [maskEditorSource, setMaskEditorSource] = useState("");
  const [maskSupport, setMaskSupport] = useState<MaskSupport>();
  const [maskDescription, setMaskDescription] = useState("face");
  const [suggestingSource, setSuggestingSource] = useState("");
  const [suggestion, setSuggestion] = useState<{ sourceId: string; preview: string }>();
  const [sharpenUnblur, setSharpenUnblur] = useState(Boolean(reusableModel && initialRequest?.sharpenUnblur));
  const [prompt, setPrompt] = useState(initialRequest?.prompt ?? "");
  const [steps, setSteps] = useState(reusableModel ? initialRequest?.steps ?? reusableModel.controls.steps.defaultValue : selected?.controls.steps.defaultValue ?? 20);
  const [guidanceScale, setGuidanceScale] = useState(reusableModel ? initialRequest?.guidanceScale ?? reusableModel.controls.guidance?.defaultValue ?? 1 : selected?.controls.guidance?.defaultValue ?? 1);
  const [sampleSolver, setSampleSolver] = useState(reusableModel ? initialRequest?.sampleSolver ?? reusableModel.controls.defaultSolver ?? "" : selected?.controls.defaultSolver ?? "");
  const [scheduler, setScheduler] = useState(reusableModel ? initialRequest?.scheduler ?? reusableModel.controls.defaultScheduler ?? "" : selected?.controls.defaultScheduler ?? "");
  const [accelerationPreset, setAccelerationPreset] = useState<LoraAccelerationPreset | undefined>(() => reusableModel?.loraCatalog.accelerationPresets?.find((candidate) => candidate.id === initialRequest?.loraPresetId));
  const previousAccelerationValues = useRef({ steps: initialRequest?.steps ?? 20, guidance: initialRequest?.guidanceScale ?? reusableModel?.controls.guidance?.defaultValue ?? 1 });
  const [reuseSelections, setReuseSelections] = useState(Boolean(reusableModel));
  const [error, setError] = useState(initialRequest && !reusableModel ? "The saved model is no longer available. Choose another model before submitting." : "");
  const [submitting, setSubmitting] = useState(false);
  const [submissionProgress, setSubmissionProgress] = useState<{ current: number; total: number }>();
  const qwenModel = models.find((model) => model.key === "qwen-image-edit" && model.availability === "available");
  const faceSwapModels = models.filter((model) => model.faceSwapKind && model.availability === "available");
  const referenceModels = models.filter((model) => model.availability === "available" && model.maxReferenceImages);
  const textToImageModels = models.filter((model) => model.availability === "available" && supportsTextToImage(model));
  const sharpenUnblurAvailable = Boolean(qwenModel?.loraCatalog.loras.some((name) => name.toLocaleLowerCase() === SHARPEN_UNBLUR_LORA.name.toLocaleLowerCase()));
  // The face-swap LoRA takes one face, so the preset collapses the character
  // toggles down to a single chosen reference image.
  const characterReferenceOptions = characters.flatMap((character) => character.references.map((reference) => ({ id: reference.id, characterId: character.id, characterName: character.name, gender: character.gender })));
  const selectedCharacterReferenceIds = faceSwap
    ? characterReferenceOptions.filter((option) => option.id === faceSwapReferenceId).map((option) => option.id)
    : characterReferenceOptions.filter((option) => characterIds.includes(option.characterId)).map((option) => option.id);
  const manualReferenceCount = referenceFiles.length + referenceUploadIds.length + referenceAssetIds.length;
  // Face swap takes exactly one face, so saved locations never ride along with it.
  const selectedLocationRefIds = faceSwap ? [] : selectedLocationReferenceIds(locationChoices, locations);
  const referenceCount = manualReferenceCount + selectedCharacterReferenceIds.length + selectedLocationRefIds.length;
  const loraNames = selected?.loraCatalog.supported ? selectableLoraItems(selected.loraCatalog).map((item) => item.filename) : [];
  const referenceLimit = (skipSource ? selected?.maxReferenceImages : selected?.maxReferenceImagesWithSource) ?? 0;
  const fallbackReferenceLimit = (skipSource ? referenceModels[0]?.maxReferenceImages : referenceModels[0]?.maxReferenceImagesWithSource) ?? 0;
  const batchPreset = faceSwap || sharpenUnblur;
  const sourceCount = sourceFiles.length || (sourceUploadId || sourceAssetId ? 1 : 0);
  const fiboTurbo = selected?.logicalKey === "fibo2-edit" && selected.lockedGuidance === 1;
  const effectiveGuidance = faceSwap && selected?.faceSwapKind === "qwen" ? 1 : selected?.lockedGuidance ?? accelerationPreset?.settings.guidanceScale ?? guidanceScale;
  const qwenFaceSwap = faceSwap && selected?.faceSwapKind === "qwen";
  const maskSources = sourceFiles.length ? sourceFiles.map((source, index) => ({ id: source.id, preview: source.preview, label: `Source ${index + 1}: ${source.file.name}` })) : sourceUploadId ? [{ id: sourceUploadId, preview: `/api/uploads/${sourceUploadId}/content`, label: "Source image" }] : sourceAssetId ? [{ id: sourceAssetId, preview: assets.find((asset) => asset.id === sourceAssetId)?.contentUrl ?? `/api/assets/${sourceAssetId}/content`, label: "Source image" }] : [];
  const activeMaskSource = maskSources.find((source) => source.id === maskEditorSource);
  const hasMasks = faceSwap && maskSources.some((source) => masks[source.id]);
  const effectiveSolver = qwenFaceSwap ? "lightning" : accelerationPreset?.settings.sampleSolver ?? sampleSolver;

  const selectModel = (nextKey: string) => {
    const next = models.find((model) => model.key === nextKey);
    setModelKey(nextKey);
    setSteps(faceSwap && next?.faceSwapKind === "qwen" ? FACE_SWAP_STEPS : next?.controls.steps.defaultValue ?? 20);
    if (faceSwap && next?.faceSwapKind) setPrompt(next.faceSwapKind === "qwen" ? faceSwapPrompt(faceSwapGender) : KREA_FACE_SWAP_PROMPT);
    setGuidanceScale(next?.controls.guidance?.defaultValue ?? 1);
    setSampleSolver(next?.controls.defaultSolver ?? "");
    setScheduler(next?.controls.defaultScheduler ?? "");
    setAccelerationPreset(undefined);
    setReuseSelections(false);
  };

  const createPreview = (next: Blob) => {
    const url = URL.createObjectURL(next);
    previewUrls.current.add(url);
    return url;
  };

  const addSourceFiles = (files: File[]) => {
    const valid = files.filter((item) => item.type.startsWith("image/"));
    const remaining = (batchPreset ? MAX_BATCH_SOURCES : 1) - (batchPreset ? sourceFiles.length : 0);
    const accepted = valid.slice(0, Math.max(0, remaining));
    if (!accepted.length) {
      setError(batchPreset && sourceFiles.length >= MAX_BATCH_SOURCES ? `Choose no more than ${MAX_BATCH_SOURCES} source images.` : "Choose a valid source image.");
      return;
    }
    if (accepted.length !== files.length) setError(batchPreset ? `Only the first ${MAX_BATCH_SOURCES} valid source images were added.` : "Only one valid source image was added.");
    const additions = accepted.map((item) => ({ id: crypto.randomUUID(), file: item, preview: createPreview(item) }));
    setSourceFiles((current) => {
      if (batchPreset) return [...current, ...additions];
      current.forEach((item) => {
        URL.revokeObjectURL(item.preview);
        previewUrls.current.delete(item.preview);
      });
      return additions;
    });
    setSourceUploadId("");
    setSourceAssetId("");
  };

  const removeSourceFile = (id: string) => {
    setSourceFiles((current) => current.filter((item) => {
      if (item.id !== id) return true;
      URL.revokeObjectURL(item.preview);
      previewUrls.current.delete(item.preview);
      return false;
    }));
  };

  const limitSourceFilesToOne = () => {
    setSourceFiles((current) => {
      current.slice(1).forEach((item) => {
        URL.revokeObjectURL(item.preview);
        previewUrls.current.delete(item.preview);
      });
      return current.slice(0, 1);
    });
  };

  const clearSourceFiles = () => {
    setSourceFiles((current) => {
      current.forEach((item) => {
        URL.revokeObjectURL(item.preview);
        previewUrls.current.delete(item.preview);
      });
      return [];
    });
  };

  const setSkipSourceEnabled = (enabled: boolean) => {
    setError("");
    setSkipSource(enabled);
    if (!enabled) return;
    clearSourceFiles();
    setSourceUploadId("");
    setSourceAssetId("");
    if (!selected || !supportsTextToImage(selected)) { const fallback = textToImageModels[0]; if (fallback) selectModel(fallback.key); }
  };

  const addReferenceFiles = (files: File[]) => {
    const target = selected?.maxReferenceImages ? selected : referenceModels[0];
    if (!target) {
      setError("No installed image-edit model accepts reference images.");
      return;
    }
    // Face swap always ends up with a single reference, so an upload replaces whatever face was chosen.
    const limit = faceSwap ? 1 : (skipSource ? target.maxReferenceImages : target.maxReferenceImagesWithSource) ?? 0;
    const remaining = limit - (faceSwap ? manualReferenceCount : referenceCount);
    if (remaining <= 0) {
      setError(faceSwap ? "Face swap uses exactly one reference image." : `${target.displayName} accepts no more than ${limit} reference images${skipSource ? "" : " alongside the image being edited"}.`);
      return;
    }
    const accepted = files.filter((item) => item.type.startsWith("image/")).slice(0, remaining);
    if (accepted.length !== files.length) setError(`Only the first ${remaining} valid image references were added.`);
    setReferenceFiles((current) => [...current, ...accepted.map((item) => ({ id: crypto.randomUUID(), file: item, preview: createPreview(item) }))]);
    if (accepted.length && faceSwap) setFaceSwapReferenceId("");
    if (accepted.length && target.key !== modelKey) selectModel(target.key);
  };

  const clearManualReferences = () => {
    setReferenceFiles((current) => {
      current.forEach((item) => {
        URL.revokeObjectURL(item.preview);
        previewUrls.current.delete(item.preview);
      });
      return [];
    });
    setReferenceUploadIds([]);
    setReferenceAssetIds([]);
  };

  const removeReferenceFile = (id: string) => {
    setReferenceFiles((current) => current.filter((item) => {
      if (item.id !== id) return true;
      URL.revokeObjectURL(item.preview);
      previewUrls.current.delete(item.preview);
      return false;
    }));
  };

  const selectFaceSwapGender = (next: CharacterGender) => {
    setFaceSwapGender(next);
    if (qwenFaceSwap) setPrompt(faceSwapPrompt(next));
  };

  const selectFaceSwapReference = (option?: { id: string; gender: CharacterGender }) => {
    setError("");
    setFaceSwapReferenceId(option?.id ?? "");
    if (option) {
      selectFaceSwapGender(option.gender);
      clearManualReferences();
    }
  };

  const setFaceSwapEnabled = (enabled: boolean) => {
    setError("");
    setFaceSwap(enabled);
    if (enabled) {
      if (!sharpenUnblur) {
        previousPrompt.current = prompt;
        previousSteps.current = steps;
      }
      setSharpenUnblur(false);
      setSkipSource(false);
      setAccelerationPreset(undefined);
      const target = selected?.faceSwapKind ? selected : faceSwapModels[0];
      if (target) selectModel(target.key);
      setSteps(target?.faceSwapKind === "qwen" ? FACE_SWAP_STEPS : target?.controls.steps.defaultValue ?? 8);
      // Fall back to the first saved reference so a stocked library never forces an upload.
      const preselected = manualReferenceCount ? undefined : characterReferenceOptions[0];
      const gender = preselected?.gender ?? faceSwapGender;
      setFaceSwapReferenceId(preselected?.id ?? "");
      setFaceSwapGender(gender);
      setPrompt(target?.faceSwapKind === "krea" ? KREA_FACE_SWAP_PROMPT : faceSwapPrompt(gender));
    } else {
      setBatchFaceSwap(false);
      limitSourceFilesToOne();
      setPrompt(previousPrompt.current);
      setSteps(previousSteps.current);
    }
  };

  const setSharpenUnblurEnabled = (enabled: boolean) => {
    setError("");
    setSharpenUnblur(enabled);
    if (enabled) {
      if (!faceSwap) previousPrompt.current = prompt;
      if (qwenModel) selectModel(qwenModel.key);
      if (faceSwap) {
        setFaceSwap(false);
        setBatchFaceSwap(false);
        setSteps(previousSteps.current);
      }
      setSkipSource(false);
      setAccelerationPreset(undefined);
      setPrompt(SHARPEN_UNBLUR_PROMPT);
    } else {
      limitSourceFilesToOne();
      setPrompt(previousPrompt.current);
    }
  };

  // Read through a ref so pasting does not resubscribe on every render: the
  // handler is rebuilt each time now that the compiler memoizes it for us.
  const pasteSource = useRef<(files: File[]) => void>(undefined);
  useEffect(() => { pasteSource.current = skipSource ? undefined : addSourceFiles; });

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const images = [...(event.clipboardData?.files ?? [])].filter((item) => item.type.startsWith("image/"));
      if (images.length) pasteSource.current?.(images);
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, []);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  useEffect(() => {
    if (!faceSwap) return;
    const controller = new AbortController();
    void fetch("/api/masks", { signal: controller.signal }).then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Magic Mask discovery failed.");
      if (!controller.signal.aborted) setMaskSupport(result);
    }).catch((failure: unknown) => {
      if (!controller.signal.aborted) setMaskSupport({ supported: false, fake: false, reason: failure instanceof Error ? failure.message : "Magic Mask discovery failed." });
    });
    return () => controller.abort();
  }, [faceSwap]);

  /** One upload per picked file, so enhancing before submitting does not send it twice. */
  async function cachedUpload(item: ReferenceFile) {
    const cached = uploadedFiles.current.get(item.id);
    if (cached) return cached;
    const uploadId = await uploadImage(item.file);
    uploadedFiles.current.set(item.id, uploadId);
    return uploadId;
  }

  async function prepareMask(sourceKey: string, source: { sourceUploadId?: string; sourceAssetId?: string }) {
    const selection = faceSwap ? masks[sourceKey] : undefined;
    if (!selection) return undefined;
    const cached = selection.uploadId ?? uploadedMasks.current.get(selection.preview);
    if (cached) return cached;
    if (!selection.blob) throw new Error("The mask could not be found. Edit and save its mask again.");
    const body = new FormData();
    body.set("mask", selection.blob, "mask.png");
    if (source.sourceUploadId) body.set("sourceUploadId", source.sourceUploadId);
    if (source.sourceAssetId) body.set("sourceAssetId", source.sourceAssetId);
    const response = await fetch("/api/uploads/mask", { method: "POST", body });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "The mask could not be uploaded.");
    const maskId = String(result.upload.id);
    uploadedMasks.current.set(selection.preview, maskId);
    return maskId;
  }

  async function suggestMask(sourceKey: string) {
    setError("");
    setSuggestingSource(sourceKey);
    try {
      const picked = sourceFiles.find((source) => source.id === sourceKey);
      const selection = picked ? { sourceUploadId: await cachedUpload(picked) } : sourceUploadId ? { sourceUploadId } : { sourceAssetId };
      const response = await fetch("/api/masks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...selection, modelKey, description: maskDescription }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The mask suggestion could not be generated.");
      setSuggestion({ sourceId: sourceKey, preview: `/api/uploads/${String(result.upload.id)}/content` });
      setMaskEditorSource(sourceKey);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The mask suggestion could not be generated.");
    } finally {
      setSuggestingSource("");
    }
  }

  async function prepareEnhanceImages() {
    const pickedSource = !skipSource && sourceFiles[0] ? await cachedUpload(sourceFiles[0]) : undefined;
    const chosenSource = pickedSource ?? (skipSource ? undefined : sourceUploadId || undefined);
    return {
      sourceUploadId: chosenSource,
      sourceAssetId: !skipSource && !chosenSource ? sourceAssetId || undefined : undefined,
      referenceUploadIds: [...referenceUploadIds, ...await Promise.all(referenceFiles.map(cachedUpload))],
      referenceAssetIds,
      characterReferenceIds: selectedCharacterReferenceIds,
      locationReferenceIds: selectedLocationRefIds,
    };
  }

  /** Switching a location's images on moves to a reference-capable model, as the character toggles do. */
  const changeLocationChoices = (next: LocationReferenceChoice[]) => {
    setLocationChoices(next);
    if (next.length > locationChoices.length && !selected?.maxReferenceImages && referenceModels[0]) selectModel(referenceModels[0].key);
  };

  return <form className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]" onSubmit={async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    setError("");
    if (faceSwap && referenceCount !== 1) {
      setError("Face swap requires exactly one reference image.");
      return;
    }
    if (hasMasks && !selected?.supportsMask) {
      setError("This installed model does not advertise masking. Refresh models or choose another eligible model.");
      return;
    }
    // Disabled fieldsets are omitted from FormData, so snapshot before locking the form.
    const data = new FormData(form);
    setSubmitting(true);
    setSubmissionProgress(undefined);
    let submittedCount = 0;
    try {
      const submittedSources: Array<{ sourceKey: string; sourceUploadId?: string; sourceAssetId?: string; maskUploadId?: string }> = [];
      if (!skipSource) for (const source of sourceFiles) {
        const sourceSelection = { sourceUploadId: await cachedUpload(source) };
        submittedSources.push({ sourceKey: source.id, ...sourceSelection, maskUploadId: await prepareMask(source.id, sourceSelection) });
      }
      if (!submittedSources.length) {
        const sourceSelection = { sourceUploadId: skipSource ? undefined : sourceUploadId || undefined, sourceAssetId: skipSource || sourceUploadId ? undefined : sourceAssetId || undefined };
        const sourceKey = sourceUploadId || sourceAssetId;
        submittedSources.push({ sourceKey, ...sourceSelection, maskUploadId: await prepareMask(sourceKey, sourceSelection) });
      }
      const submittedReferenceUploadIds = [...referenceUploadIds, ...await Promise.all(referenceFiles.map(cachedUpload))];
      let lastJobId = "";
      for (const submittedSource of submittedSources) {
        setSubmissionProgress({ current: submittedCount + 1, total: submittedSources.length });
        const response = await fetch("/api/jobs/image-edit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceUploadId: submittedSource.sourceUploadId,
            sourceAssetId: submittedSource.sourceAssetId,
            maskUploadId: submittedSource.maskUploadId,
            referenceUploadIds: submittedReferenceUploadIds,
            referenceAssetIds,
            characterReferenceIds: selectedCharacterReferenceIds,
            locationReferenceIds: selectedLocationRefIds,
            faceSwap,
            faceSwapGender,
            sharpenUnblur,
            prompt,
            negativePrompt: selected?.supportsNegativePrompt && !fiboTurbo ? data.get("negativePrompt") : "",
            modelKey,
            resolution: data.get("resolution") || undefined,
            steps,
            guidanceScale: selected?.controls.guidance ? effectiveGuidance : undefined,
            sampleSolver: sampleSolver || undefined,
            scheduler: scheduler || undefined,
            seed: data.get("seed") ? Number(data.get("seed")) : undefined,
            loraPresetId: faceSwap || sharpenUnblur ? undefined : data.get("loraPresetId") || undefined,
            loras: faceSwap || sharpenUnblur ? [] : readLoraSelections(data),
            advanced: {},
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Image editing could not be started.");
        submittedCount += 1;
        lastJobId = String(result.job.id);
      }
      router.push(`/jobs?focus=${lastJobId}`);
    } catch (submissionError) {
      const message = submissionError instanceof Error ? submissionError.message : "Image editing could not be started.";
      setError(submittedCount ? `${submittedCount} of ${sourceCount} jobs started. ${message}` : message);
      if (submittedCount && sourceFiles.length) setSourceFiles((current) => current.slice(submittedCount));
      setSubmitting(false);
      setSubmissionProgress(undefined);
    }
  }}>
    <fieldset disabled={submitting || Boolean(suggestingSource)} className="contents">
    <div className="flex gap-2 border-b border-[var(--line)] pb-3 lg:col-span-2" role="tablist" aria-label="Image edit workflow">
      <button type="button" role="tab" aria-selected={!batchFaceSwap} className={`min-h-11 rounded-md px-4 text-sm font-bold ${!batchFaceSwap ? "bg-[var(--teal)] text-white" : "bg-[var(--surface)]"}`} onClick={() => { setBatchFaceSwap(false); if (batchFaceSwap) setFaceSwapEnabled(false); }}>Edit image</button>
      <button type="button" role="tab" aria-selected={batchFaceSwap} disabled={!faceSwapModels.length || submitting} className={`min-h-11 rounded-md px-4 text-sm font-bold disabled:opacity-50 ${batchFaceSwap ? "bg-[var(--teal)] text-white" : "bg-[var(--surface)]"}`} onClick={() => { if (!faceSwap) setFaceSwapEnabled(true); setBatchFaceSwap(true); }}>Batch face swap</button>
    </div>
    <div className="min-w-0 space-y-6">
      <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h2 className="text-sm font-bold">Source {batchPreset ? "images" : "image"}</h2>{batchPreset && <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Each source becomes a separate job with these preset settings.</p>}</div>
          <div className="flex shrink-0 items-center gap-4">
            {batchPreset && <span className="text-xs font-bold text-[var(--muted)]">{sourceCount}/{MAX_BATCH_SOURCES}</span>}
            {textToImageModels.length > 0 && <label className={`flex items-center gap-3 ${batchPreset ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
              <span className="text-xs font-bold">Skip the source image</span>
              <span className="relative h-6 w-11 shrink-0">
                <input type="checkbox" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed" role="switch" checked={skipSource} disabled={batchPreset} onChange={(event) => setSkipSourceEnabled(event.target.checked)} />
                <span aria-hidden="true" className="absolute inset-0 rounded-full bg-[#aeb5af] transition-colors after:absolute after:left-1 after:top-1 after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-[var(--teal)] peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--teal)]" />
              </span>
            </label>}
          </div>
        </div>
        {skipSource ? <p className="mt-3 border border-dashed border-[#9ca69d] bg-[#f6f4ee] p-6 text-center text-sm leading-6 text-[var(--muted)]">Generating from the prompt alone. {selected?.displayName ?? "This model"} also renders text-to-image, so no image to edit is needed.</p> : <>
          <label onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addSourceFiles([...event.dataTransfer.files]); }} className={`mt-3 flex cursor-pointer items-center justify-center overflow-hidden border border-dashed border-[#9ca69d] bg-[#f6f4ee] text-center hover:border-[var(--teal)] ${sourceFiles.length > 1 ? "min-h-28" : "min-h-52"}`}>
            {sourceFiles.length === 1 ? <span className="relative block h-80 w-full"><Image src={sourceFiles[0].preview} alt="Selected source preview" fill sizes="(max-width: 1024px) 100vw, 70vw" className="object-contain" unoptimized /></span> : sourceFiles.length > 1 ? <span><ImagePlus className="mx-auto mb-2 text-[var(--teal)]" size={26} /><strong className="block">Add more source images</strong><span className="mt-1 block text-xs text-[var(--muted)]">{sourceFiles.length} selected</span></span> : sourceUploadId ? <span className="relative block h-80 w-full"><Image src={`/api/uploads/${sourceUploadId}/content`} alt="Selected source preview" fill sizes="(max-width: 1024px) 100vw, 70vw" className="object-contain" unoptimized /></span> : <span><ImagePlus className="mx-auto mb-3 text-[var(--teal)]" size={30} /><strong className="block">Drop, paste, or choose {batchPreset ? "source images" : "an image"}</strong><span className="mt-1 block text-xs text-[var(--muted)]">JPEG, PNG, or WebP{batchPreset ? `, up to ${MAX_BATCH_SOURCES}` : ""}</span></span>}
            <input className="sr-only" type="file" multiple={batchPreset} accept="image/jpeg,image/png,image/webp" disabled={batchPreset && sourceFiles.length >= MAX_BATCH_SOURCES} onChange={(event) => { addSourceFiles([...(event.target.files ?? [])]); event.target.value = ""; }} />
          </label>
          {sourceFiles.length > 1 && <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">{sourceFiles.map((source, index) => <div key={source.id} className="relative aspect-square overflow-hidden border border-[var(--line)] bg-[#f6f4ee]"><Image src={source.preview} alt={`Source ${index + 1}`} fill sizes="(max-width: 640px) 50vw, 220px" className="object-cover" unoptimized /><span className="absolute bottom-2 left-2 rounded-sm bg-white px-2 py-1 text-xs font-bold shadow-sm">{index + 1}</span><button type="button" onClick={() => removeSourceFile(source.id)} title="Remove source" aria-label={`Remove source ${index + 1}`} className="absolute right-2 top-2 grid size-9 place-items-center rounded-md bg-white text-[var(--foreground)] shadow-sm"><Trash2 size={16} /></button></div>)}</div>}
          {assets.length > 0 && <label className="mt-4 block text-sm font-bold">Or choose an output<select value={sourceAssetId} onChange={(event) => { setSourceAssetId(event.target.value); if (event.target.value) { clearSourceFiles(); setSourceUploadId(""); } }} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 font-normal"><option value="">Select an image...</option>{assets.map((asset) => <option key={asset.id} value={asset.id}>{asset.filename}</option>)}</select></label>}
        </>}
      </section>

      {faceSwap && sourceCount > 0 && <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
        <h2 className="text-sm font-bold">Target face masks</h2>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Optional: select the original face or head to replace. Each source has its own mask. Unmasked images use the normal face-swap recipe.</p>
        {!selected?.supportsMask && <p role="alert" className="mt-3 text-xs font-bold text-[var(--accent)]">The installed model does not advertise image masking. Refresh models or update WanGP to enable it.</p>}
        <label className="mt-4 block text-xs font-bold">Face to auto-mask<input value={maskDescription} maxLength={500} onChange={(event) => setMaskDescription(event.target.value)} placeholder="For example: the face of the woman on the left" className="mt-2 min-h-11 w-full rounded-md border border-[var(--line)] bg-white px-3 text-sm font-normal" /></label>
        <p className="mt-2 text-xs leading-5 text-[var(--muted)]">Automatic masks are suggestions: they can select the wrong face or multiple faces. Review and save each one. WanGP may download SAM3 weights on first use.</p>
        {maskSupport?.fake && <p className="mt-2 text-xs font-bold text-[var(--accent)]">Fake mode: suggestions are illustrative fixture masks, not real face detections.</p>}
        {maskSupport?.reason && <p role="status" className="mt-2 text-xs text-[var(--accent)]">{maskSupport.reason}</p>}
        {suggestingSource && <p role="status" className="mt-2 text-sm font-bold">Generating mask suggestion...</p>}
        <div className="mt-4 space-y-3">{maskSources.map((source) => <div key={source.id} className="flex flex-wrap items-center gap-3 border border-[var(--line)] bg-white p-3">
          <span className="relative size-16 shrink-0 overflow-hidden"><Image src={source.preview} alt="" fill sizes="64px" className="object-contain" unoptimized /></span>
          <div className="min-w-0 flex-1"><p className="truncate text-xs font-bold">{source.label}</p><p className="mt-1 text-xs text-[var(--muted)]">{masks[source.id] ? "Mask saved" : "No mask"}</p></div>
          <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto"><button type="button" aria-label={`Suggest mask for ${source.label}`} disabled={!selected?.supportsMask || !maskSupport?.supported || !maskDescription.trim() || submitting} onClick={() => { void suggestMask(source.id); }} className="min-h-11 rounded-md border border-[var(--line)] px-3 text-xs font-bold disabled:opacity-50">Suggest mask</button><button type="button" aria-label={`Edit mask for ${source.label}`} disabled={!selected?.supportsMask || submitting} onClick={() => { setSuggestion(undefined); setMaskEditorSource(source.id); }} className="min-h-11 rounded-md border border-[var(--line)] px-3 text-xs font-bold disabled:opacity-50">{masks[source.id] ? "Edit mask" : "Paint mask"}</button></div>
        </div>)}</div>
      </section>}

      <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
        <div className="flex items-start justify-between gap-4"><div><h2 className="text-sm font-bold">Reference images</h2><p className="mt-1 text-xs leading-5 text-[var(--muted)]">{faceSwap ? "Face swap uses exactly one reference: the face to bring in." : "People or objects the model should carry into the edited image."}</p></div><span className="shrink-0 text-xs font-bold text-[var(--muted)]">{referenceCount}/{faceSwap ? 1 : referenceLimit || fallbackReferenceLimit}</span></div>
        {characterReferenceOptions.length > 0 && (faceSwap
          ? <fieldset className="mt-3 border border-[var(--line)] bg-white p-3">
            <legend className="px-1 text-xs font-bold">Saved character face</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {characterReferenceOptions.map((option, index) => <label key={option.id} className="flex min-w-0 cursor-pointer items-center gap-3 border border-[var(--line)] p-2 text-xs">
                <input type="radio" name="faceSwapReference" checked={faceSwapReferenceId === option.id} onChange={() => selectFaceSwapReference(option)} className="shrink-0 accent-[var(--teal)]" />
                <span className="relative size-10 shrink-0 overflow-hidden rounded-full bg-[#f6f4ee]"><Image src={`/api/settings/character-references/${option.id}/content`} alt={`${option.characterName} reference ${index + 1}`} fill sizes="40px" className="object-cover" unoptimized /></span>
                <span className="truncate font-bold">{option.characterName}</span>
              </label>)}
              <label className="flex cursor-pointer items-center gap-3 border border-[var(--line)] p-2 text-xs">
                <input type="radio" name="faceSwapReference" checked={!faceSwapReferenceId} onChange={() => selectFaceSwapReference()} className="shrink-0 accent-[var(--teal)]" />
                <span className="font-bold">Upload a face instead</span>
              </label>
            </div>
          </fieldset>
          : <div className="mt-3 space-y-2">{characters.filter((character) => character.references.length > 0).map((character) => <label key={character.id} className="flex cursor-pointer items-center justify-between gap-3 border border-[var(--line)] bg-white p-3">
            <span className="flex min-w-0 items-center gap-3">
              <span className="flex -space-x-3">{character.references.map((reference, index) => <span key={reference.id} className="relative size-10 overflow-hidden rounded-full border-2 border-white bg-[#f6f4ee]"><Image src={`/api/settings/character-references/${reference.id}/content`} alt={`${character.name} reference ${index + 1}`} fill sizes="40px" className="object-cover" unoptimized /></span>)}</span>
              <span className="min-w-0"><span className="flex items-center gap-2 truncate text-sm font-bold"><UserRoundCheck size={17} />{character.name}</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">{character.references.length} reference image{character.references.length === 1 ? "" : "s"} saved in Settings.</span></span>
            </span>
            <input type="checkbox" role="switch" aria-label={`Use ${character.name} reference images`} checked={characterIds.includes(character.id)} onChange={(event) => { setCharacterIds((current) => event.target.checked ? [...current, character.id] : current.filter((id) => id !== character.id)); if (event.target.checked && !selected?.maxReferenceImages && referenceModels[0]) selectModel(referenceModels[0].key); }} className="size-5 shrink-0 accent-[var(--teal)]" />
          </label>)}</div>)}
        {!faceSwap && <LocationReferenceRows locations={locations} choices={locationChoices} onChange={changeLocationChoices} />}
        <label onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); addReferenceFiles([...event.dataTransfer.files]); }} className="mt-3 flex min-h-28 cursor-pointer items-center justify-center border border-dashed border-[#9ca69d] bg-[#f6f4ee] px-4 text-center hover:border-[var(--teal)]">
          <span><Upload className="mx-auto mb-2 text-[var(--teal)]" size={24} /><strong className="block text-sm">Drop or choose reference images</strong></span>
          <input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => { addReferenceFiles([...(event.target.files ?? [])]); event.target.value = ""; }} />
        </label>
        {(referenceUploadIds.length > 0 || referenceFiles.length > 0) && <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">{referenceUploadIds.map((uploadId, index) => <div key={uploadId} className="relative aspect-square overflow-hidden border border-[var(--line)] bg-[#f6f4ee]"><Image src={`/api/uploads/${uploadId}/content`} alt={`Saved reference ${index + 1}`} fill sizes="(max-width: 640px) 50vw, 220px" className="object-cover" unoptimized /><button type="button" onClick={() => setReferenceUploadIds((current) => current.filter((id) => id !== uploadId))} title="Remove reference" aria-label={`Remove saved reference ${index + 1}`} className="absolute right-2 top-2 grid size-9 place-items-center rounded-md bg-white text-[var(--foreground)] shadow-sm"><Trash2 size={16} /></button></div>)}{referenceFiles.map((reference, index) => <div key={reference.id} className="relative aspect-square overflow-hidden border border-[var(--line)] bg-[#f6f4ee]"><Image src={reference.preview} alt={`Reference ${referenceUploadIds.length + index + 1}`} fill sizes="(max-width: 640px) 50vw, 220px" className="object-cover" unoptimized /><button type="button" onClick={() => removeReferenceFile(reference.id)} title="Remove reference" aria-label={`Remove reference ${referenceUploadIds.length + index + 1}`} className="absolute right-2 top-2 grid size-9 place-items-center rounded-md bg-white text-[var(--foreground)] shadow-sm"><Trash2 size={16} /></button></div>)}</div>}
        {assets.length > 0 && <fieldset className="mt-4"><details open={referenceOutputsOpen} onToggle={(event) => setReferenceOutputsOpen(event.currentTarget.open)} className="border border-[var(--line)] bg-white"><summary className="cursor-pointer p-3 text-sm font-bold">Or use image outputs <span className="text-xs font-normal text-[var(--muted)]">({referenceAssetIds.length ? `${referenceAssetIds.length} selected of ${assets.length}` : `${assets.length} available`})</span></summary><div className="grid max-h-80 gap-2 overflow-y-auto border-t border-[var(--line)] p-3 sm:grid-cols-2">{assets.map((asset) => { const checked = referenceAssetIds.includes(asset.id); return <label key={asset.id} className="flex min-w-0 items-center gap-3 border border-[var(--line)] bg-white p-2 text-xs"><input type="checkbox" checked={checked} disabled={!checked && referenceCount >= (faceSwap ? 1 : referenceLimit || fallbackReferenceLimit)} onChange={(event) => { setReferenceAssetIds((current) => event.target.checked ? [...current, asset.id] : current.filter((id) => id !== asset.id)); if (event.target.checked && faceSwap) setFaceSwapReferenceId(""); if (event.target.checked && !selected?.maxReferenceImages && referenceModels[0]) selectModel(referenceModels[0].key); }} /><span className="relative size-10 shrink-0 overflow-hidden bg-[#f6f4ee]"><Image src={asset.contentUrl} alt="" fill sizes="40px" className="object-cover" unoptimized /></span><span className="truncate">{asset.filename}</span></label>; })}</div></details></fieldset>}
      </section>

      <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3"><label htmlFor="edit-prompt" className="block text-sm font-bold">Edit prompt</label><span className="flex flex-wrap items-center gap-2"><EnhancePromptButton enabled={promptEnhancerEnabled} prompt={prompt} disabled={batchPreset} context={{ workflowType: "image-edit", modelKey, hasSourceImage: !skipSource && sourceCount > 0, referenceCount }} prepareImages={prepareEnhanceImages} onChange={setPrompt} onError={setError} /><InsertCharacterButton characters={characters} prompt={prompt} textarea={promptRef} disabled={faceSwap} loraNames={batchPreset ? [] : loraNames} onAddLoras={(loras) => setLoraRequest((current) => ({ id: (current?.id ?? 0) + 1, loras }))} onInsert={(value) => { setError(""); setPrompt(value); }} onOverflow={setError} />{locations.length > 0 && <InsertLocationButton locations={locations} prompt={prompt} textarea={promptRef} disabled={faceSwap} loraNames={batchPreset ? [] : loraNames} referencesUnavailable={referenceModels.length ? undefined : "No installed model accepts reference images."} onInsert={(value) => { setError(""); setPrompt(value); }} onOverflow={setError} onAddLoras={(loras) => setLoraRequest((current) => ({ id: (current?.id ?? 0) + 1, loras }))} onAttachReferences={(locationId, viewpointId) => changeLocationChoices(chooseLocationReferences(locationChoices, { locationId, viewpointId }))} />}</span></div>
        <textarea ref={promptRef} id="edit-prompt" name="prompt" required readOnly={faceSwap} rows={7} maxLength={4000} value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Describe what should change and what should stay the same..." className="w-full rounded-md border border-[#b8beb7] bg-white p-4 leading-7 outline-none focus:border-[var(--teal)] read-only:bg-[#f1f0eb]" />
        {selected?.logicalKey === "fibo2-edit" && <FiboPromptHelp editing={fiboTurbo || !skipSource && sourceCount > 0 || referenceCount > 0} />}
        <label htmlFor="edit-negative-prompt" className="mb-2 mt-5 block text-sm font-bold">Negative prompt{fiboTurbo ? " (unused by Edit Turbo)" : ""}</label>
        <textarea key={selected?.logicalKey === "fibo2-edit" ? "fibo" : "other"} id="edit-negative-prompt" name="negativePrompt" rows={4} maxLength={4000} disabled={fiboTurbo || !selected?.supportsNegativePrompt} defaultValue={initialRequest?.negativePrompt ?? (selected?.logicalKey === "fibo2-edit" ? "" : DEFAULT_NEGATIVE_PROMPT)} className="w-full rounded-md border border-[#b8beb7] bg-white p-4 text-sm leading-6 outline-none focus:border-[var(--teal)]" />
        {selected && !selected.supportsNegativePrompt && !fiboTurbo && <p className="mt-2 text-xs text-[var(--muted)]">This model does not support negative prompts.</p>}
        {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--accent)]">{error}</p>}
      </section>
    </div>

    <aside className="min-w-0 space-y-5 border border-[var(--line)] bg-[var(--surface)] p-5">
      <div className="space-y-4 border-b border-[var(--line)] pb-5">
        <label className={`flex items-center justify-between gap-3 ${faceSwapModels.length ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}>
          <span><span className="flex items-center gap-2 text-sm font-bold"><UserRoundCheck size={17} />Face swap</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">Qwen 2511 preset or Krea Identity Edit v2.</span></span>
          <span className="relative h-6 w-11 shrink-0">
            <input type="checkbox" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed" role="switch" checked={faceSwap} disabled={!faceSwapModels.length || batchFaceSwap} onChange={(event) => setFaceSwapEnabled(event.target.checked)} />
            <span aria-hidden="true" className="absolute inset-0 rounded-full bg-[#aeb5af] transition-colors after:absolute after:left-1 after:top-1 after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-[var(--teal)] peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--teal)]" />
          </span>
        </label>
        <label className={`flex items-center justify-between gap-3 ${sharpenUnblurAvailable ? "cursor-pointer" : "cursor-not-allowed opacity-60"}`}>
          <span><span className="flex items-center gap-2 text-sm font-bold"><Sparkles size={17} />Sharpen and Unblur</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">Apply the Qwen unblur and upscale LoRA.</span></span>
          <span className="relative h-6 w-11 shrink-0">
            <input type="checkbox" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed" role="switch" checked={sharpenUnblur} disabled={!sharpenUnblurAvailable} onChange={(event) => setSharpenUnblurEnabled(event.target.checked)} />
            <span aria-hidden="true" className="absolute inset-0 rounded-full bg-[#aeb5af] transition-colors after:absolute after:left-1 after:top-1 after:size-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-[var(--teal)] peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--teal)]" />
          </span>
        </label>
      </div>
      <label className="block text-sm font-bold">Model<select value={modelKey} disabled={sharpenUnblur || submitting} onChange={(event) => selectModel(event.target.value)} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 disabled:bg-[#f1f0eb]"><option value="" disabled>No model available</option>{models.map((model) => <option key={model.key} value={model.key} disabled={model.availability !== "available" || (faceSwap && !model.faceSwapKind) || (referenceCount > 0 && !model.maxReferenceImages) || (skipSource && !supportsTextToImage(model))}>{model.displayName}</option>)}</select></label>
      {referenceCount > 0 && !selected?.maxReferenceImages && <p className="-mt-3 text-[0.68rem] leading-4 text-[var(--accent)]">This model ignores reference images. Remove them or choose a reference-capable model.</p>}
      <label className="block text-sm font-bold">Resolution<select name="resolution" key={modelKey} defaultValue={reuseSelections ? initialRequest?.resolution ?? selected?.controls.defaultResolution : selected?.controls.defaultResolution} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3">{(selected?.controls.resolutions ?? [{ label: "1024x1024", value: "1024x1024" }]).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
      <label className="block text-sm font-bold">Steps<input name="steps" type="number" min={selected?.controls.steps.min ?? 1} max={selected?.controls.steps.max ?? 200} step={selected?.controls.steps.step ?? 1} value={accelerationPreset?.settings.numInferenceSteps ?? steps} disabled={faceSwap || accelerationPreset?.settings.numInferenceSteps !== undefined} onChange={(event) => setSteps(Number(event.target.value))} required className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 disabled:bg-[#f1f0eb]" /></label>
      {selected?.controls.guidance && <label className="block text-sm font-bold">Guidance (CFG)<input name="guidanceScale" type="number" min={selected.controls.guidance.min} max={selected.controls.guidance.max} step={selected.controls.guidance.step} value={effectiveGuidance} disabled={faceSwap || selected.lockedGuidance !== undefined || accelerationPreset?.settings.guidanceScale !== undefined} onChange={(event) => setGuidanceScale(Number(event.target.value))} required className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 disabled:bg-[#f1f0eb]" /></label>}
      {faceSwap ? qwenFaceSwap ? <div className="border-t border-[var(--line)] pt-4"><label className="block text-sm font-bold">Face to swap in<select value={faceSwapGender} onChange={(event) => selectFaceSwapGender(event.target.value as CharacterGender)} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3">{CHARACTER_GENDERS.map((choice) => <option key={choice} value={choice}>{choice === "female" ? "Woman" : "Man"}</option>)}</select></label><p className="mt-2 text-[0.68rem] leading-4 text-[var(--muted)]">Sets the subject wording in the head-swap prompt.</p><p className="mt-4 text-sm font-bold">Face-swap LoRAs</p><div className="mt-3 space-y-2">{FACE_SWAP_LORAS.map((lora) => <div key={lora.name} className="grid grid-cols-[minmax(0,1fr)_42px] gap-2 text-xs"><span className="truncate" title={lora.name}>{lora.name.split("/").at(-1)}</span><strong className="text-right">{lora.strength}</strong></div>)}</div></div> : <p className="border-t border-[var(--line)] pt-4 text-xs leading-5 text-[var(--muted)]">Krea uses its built-in Identity Edit v2 component. No additional LoRAs or acceleration presets are applied.</p> : sharpenUnblur ? <div className="border-t border-[var(--line)] pt-4"><p className="text-sm font-bold">Sharpen and Unblur LoRA</p><div className="mt-3 grid grid-cols-[minmax(0,1fr)_42px] gap-2 text-xs"><span className="truncate" title={SHARPEN_UNBLUR_LORA.name}>{SHARPEN_UNBLUR_LORA.name}</span><strong className="text-right">{SHARPEN_UNBLUR_LORA.strength}</strong></div><p className="mt-2 text-[0.68rem] leading-4 text-[var(--muted)]">Other LoRAs are disabled for this preset.</p></div> : <LoraSelector key={modelKey} catalog={selected?.loraCatalog ?? { supported: false, loras: [], reason: "Select a model first." }} initialLoras={reuseSelections ? initialRequest?.loras : selected?.defaultLoras} initialPresetId={reuseSelections ? initialRequest?.loraPresetId : undefined} requestedLoras={loraRequest} onPresetChange={(next) => { if (next) { previousAccelerationValues.current = { steps, guidance: guidanceScale }; setAccelerationPreset(next); } else { setAccelerationPreset(undefined); setSteps(previousAccelerationValues.current.steps); setGuidanceScale(previousAccelerationValues.current.guidance); } }} />}
      <details className="border-t border-[var(--line)] pt-4"><summary className="cursor-pointer text-sm font-bold">Advanced</summary><div className="mt-4 space-y-4">
        {selected?.controls.solvers.length ? <label className="block text-sm font-bold">Solver<select className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 disabled:bg-[#f1f0eb]" value={effectiveSolver} disabled={qwenFaceSwap || accelerationPreset?.settings.sampleSolver !== undefined} onChange={(event) => setSampleSolver(event.target.value)}><option value="">Model default</option>{qwenFaceSwap && !selected.controls.solvers.some((choice) => choice.value === "lightning") && <option value="lightning">Lightning</option>}{selected.controls.solvers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label> : null}
        {selected?.controls.schedulers.length ? <label className="block text-sm font-bold">Scheduler<select className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3" value={scheduler} onChange={(event) => setScheduler(event.target.value)}><option value="">Model default</option>{selected.controls.schedulers.map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label> : null}
        <label className="block text-sm font-bold">Seed<input name="seed" type="number" min="0" max="2147483647" placeholder="Random" defaultValue={initialRequest?.seed} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3" /></label>
      </div></details>
      <button disabled={submitting || !modelKey || (!skipSource && !sourceCount) || (faceSwap && referenceCount !== 1) || (hasMasks && !selected?.supportsMask)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-md bg-[var(--accent)] px-5 font-bold text-white disabled:opacity-50"><Paintbrush size={18} />{submitting ? submissionProgress && submissionProgress.total > 1 ? `Submitting ${submissionProgress.current} of ${submissionProgress.total}...` : "Submitting..." : faceSwap ? sourceCount > 1 ? `Start ${sourceCount} face swaps` : "Swap face" : sharpenUnblur ? sourceCount > 1 ? `Sharpen ${sourceCount} images` : "Sharpen image" : skipSource ? "Generate image" : "Edit image"}</button>
      <p className="flex gap-2 text-xs leading-5 text-[var(--muted)]"><Upload size={15} className="mt-0.5 shrink-0" />Images remain local and are sent to your configured WanGP server.</p>
    </aside>
    {activeMaskSource && <FaceMaskEditor key={activeMaskSource.id} sourceUrl={activeMaskSource.preview} initialMaskUrl={suggestion?.sourceId === activeMaskSource.id ? suggestion.preview : masks[activeMaskSource.id]?.preview} suggestion={suggestion?.sourceId === activeMaskSource.id} onClose={() => { setMaskEditorSource(""); setSuggestion(undefined); }} onSave={(blob) => {
      const old = masks[activeMaskSource.id];
      if (old?.blob) { URL.revokeObjectURL(old.preview); previewUrls.current.delete(old.preview); }
      setMasks((current) => ({ ...current, [activeMaskSource.id]: { blob, preview: createPreview(blob) } }));
      setMaskEditorSource("");
      setSuggestion(undefined);
    }} onRemove={() => {
      const old = masks[activeMaskSource.id];
      if (old?.blob) { URL.revokeObjectURL(old.preview); previewUrls.current.delete(old.preview); }
      setMasks((current) => { const next = { ...current }; delete next[activeMaskSource.id]; return next; });
      setMaskEditorSource("");
      setSuggestion(undefined);
    }} />}
    </fieldset>
  </form>;
}