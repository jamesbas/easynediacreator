"use client";

import { MapPin, Trash2, Upload, UserRoundCheck } from "lucide-react";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CharacterSummary } from "@/lib/character-prompt";
import { locationReferenceIds, type LocationSummary } from "@/lib/location-prompt";

export type ReferenceAssetOption = { id: string; filename: string; contentUrl: string };
export type PendingReference = { id: string; file: File; preview: string };
/** A saved location switched on for a generation, and which viewpoint's own images ride along with its shared ones. */
export type LocationReferenceChoice = { locationId: string; viewpointId?: string };
export type ReferenceSelectionState = { files: PendingReference[]; assetIds: string[]; characterIds: string[]; locations: LocationReferenceChoice[] };

export const emptyReferenceSelection: ReferenceSelectionState = { files: [], assetIds: [], characterIds: [], locations: [] };

/** Reference image ids for the characters the selection opted into, in library order. */
export function selectedCharacterReferenceIds(selection: ReferenceSelectionState, characters: CharacterSummary[]) {
  return characters.filter((character) => selection.characterIds.includes(character.id)).flatMap((character) => character.references.map((reference) => reference.id));
}

/** Reference image ids for the chosen locations, in library order; `sharedOnly` leaves the viewpoint images out. */
export function selectedLocationReferenceIds(choices: LocationReferenceChoice[], locations: LocationSummary[], sharedOnly = false) {
  return locations.flatMap((location) => {
    const choice = choices.find((candidate) => candidate.locationId === location.id);
    return choice ? locationReferenceIds(location, sharedOnly ? undefined : choice.viewpointId) : [];
  });
}

export function countReferenceSelection(selection: ReferenceSelectionState, characters: CharacterSummary[], locations: LocationSummary[] = [], sharedOnly = false) {
  return selection.files.length + selection.assetIds.length + selectedCharacterReferenceIds(selection, characters).length + selectedLocationReferenceIds(selection.locations, locations, sharedOnly).length;
}

/** Turns a location on with the given viewpoint, or switches its viewpoint when it is already on. */
export function chooseLocationReferences(choices: LocationReferenceChoice[], choice: LocationReferenceChoice) {
  return choices.some((candidate) => candidate.locationId === choice.locationId)
    ? choices.map((candidate) => (candidate.locationId === choice.locationId ? choice : candidate))
    : [...choices, choice];
}

/** One switch per saved location or object that has images, with a picker for which viewpoint's images join the shared ones. */
export function LocationReferenceRows({ locations, choices, onChange, disabled, sharedOnly }: { locations: LocationSummary[]; choices: LocationReferenceChoice[]; onChange: (next: LocationReferenceChoice[]) => void; disabled?: boolean; sharedOnly?: boolean }) {
  const withReferences = locations.filter((location) => location.references.length > 0 || (!sharedOnly && location.viewpoints.some((viewpoint) => viewpoint.references.length > 0)));
  if (!withReferences.length) return null;
  return <div className="mt-2 space-y-2">{withReferences.map((location) => {
    const choice = choices.find((candidate) => candidate.locationId === location.id);
    const ids = locationReferenceIds(location, sharedOnly ? undefined : choice?.viewpointId);
    const viewpointsWithImages = sharedOnly ? [] : location.viewpoints.filter((viewpoint) => viewpoint.references.length > 0);
    return <div key={location.id} className={`border border-[var(--line)] bg-white p-3 ${disabled ? "opacity-60" : ""}`}>
      <label className={`flex items-center justify-between gap-3 ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}>
        <span className="flex min-w-0 items-center gap-3">
          <span className="flex -space-x-3">{ids.slice(0, 4).map((id, index) => <span key={id} className="relative size-10 overflow-hidden rounded-md border-2 border-white bg-[#f6f4ee]"><Image src={`/api/settings/location-references/${id}/content`} alt={`${location.name} reference ${index + 1}`} fill sizes="40px" className="object-cover" unoptimized /></span>)}</span>
          <span className="min-w-0"><span className="flex items-center gap-2 truncate text-sm font-bold"><MapPin size={17} />{location.name}</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">{ids.length ? `${ids.length} reference image${ids.length === 1 ? "" : "s"}` : "No shared images"}{sharedOnly && location.viewpoints.some((viewpoint) => viewpoint.references.length) ? " (shared only; viewpoint images are not used in sequences)" : ""}.</span></span>
        </span>
        <input type="checkbox" role="switch" aria-label={`Use ${location.name} reference images`} checked={Boolean(choice)} disabled={disabled} onChange={(event) => onChange(event.target.checked ? chooseLocationReferences(choices, { locationId: location.id }) : choices.filter((candidate) => candidate.locationId !== location.id))} className="size-5 shrink-0 accent-[var(--teal)]" />
      </label>
      {choice && viewpointsWithImages.length > 0 && <label className="mt-3 block text-xs font-bold">Viewpoint images
        <select value={choice.viewpointId ?? ""} disabled={disabled} onChange={(event) => onChange(chooseLocationReferences(choices, { locationId: location.id, viewpointId: event.target.value || undefined }))} className="mt-1 min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-xs font-normal">
          <option value="">Shared images only</option>
          {viewpointsWithImages.map((viewpoint) => <option key={viewpoint.id} value={viewpoint.id}>{viewpoint.label} (+{viewpoint.references.length})</option>)}
        </select>
      </label>}
    </div>;
  })}</div>;
}

export async function uploadReferenceImage(file: File) {
  const body = new FormData();
  body.set("image", file);
  const response = await fetch("/api/uploads/image", { method: "POST", body });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Image upload failed.");
  return String(result.upload.id);
}

/**
 * Reference images for a generation: saved character photographs, fresh uploads,
 * and previous outputs. WanGP weights the earlier entries of `image_refs` more
 * heavily, which is why the character toggles sit first.
 */
export function ReferenceImagePicker({ assets, characters, locations = [], sharedLocationImagesOnly, selection, onChange, limit, description, disabledReason }: {
  assets: ReferenceAssetOption[];
  characters: CharacterSummary[];
  locations?: LocationSummary[];
  /** Image sequences send one reference set to every frame, so only a location's shared images apply. */
  sharedLocationImagesOnly?: boolean;
  selection: ReferenceSelectionState;
  onChange: (next: ReferenceSelectionState) => void;
  limit: number;
  description?: string;
  disabledReason?: string;
}) {
  const previewUrls = useRef(new Set<string>());
  const [error, setError] = useState("");
  const [outputsOpen, setOutputsOpen] = useState(selection.assetIds.length > 0);
  const count = countReferenceSelection(selection, characters, locations, sharedLocationImagesOnly);
  const disabled = Boolean(disabledReason);
  const withReferences = characters.filter((character) => character.references.length > 0);

  useEffect(() => {
    const urls = previewUrls.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  const addFiles = useCallback((incoming: File[]) => {
    setError("");
    const remaining = limit - count;
    if (remaining <= 0) { setError(`Choose no more than ${limit} reference images.`); return; }
    const accepted = incoming.filter((item) => item.type.startsWith("image/")).slice(0, remaining);
    if (!accepted.length) { setError("Choose a valid JPEG, PNG, or WebP image."); return; }
    if (accepted.length !== incoming.length) setError(`Only the first ${limit} reference images were added.`);
    const additions = accepted.map((file) => {
      const preview = URL.createObjectURL(file);
      previewUrls.current.add(preview);
      return { id: crypto.randomUUID(), file, preview };
    });
    onChange({ ...selection, files: [...selection.files, ...additions] });
  }, [count, limit, onChange, selection]);

  const removeFile = (id: string) => {
    onChange({ ...selection, files: selection.files.filter((item) => {
      if (item.id !== id) return true;
      URL.revokeObjectURL(item.preview);
      previewUrls.current.delete(item.preview);
      return false;
    }) });
  };

  return <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-7">
    <div className="flex items-start justify-between gap-4">
      <div>
        <h2 className="text-sm font-bold">Reference images</h2>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{description ?? "People or objects the model should carry into the new image."}</p>
      </div>
      <span className="shrink-0 text-xs font-bold text-[var(--muted)]">{count}/{limit}</span>
    </div>

    {withReferences.length > 0 && <div className="mt-4 space-y-2">{withReferences.map((character) => <label key={character.id} className={`flex items-center justify-between gap-3 border border-[var(--line)] bg-white p-3 ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}>
      <span className="flex min-w-0 items-center gap-3">
        <span className="flex -space-x-3">{character.references.map((reference, index) => <span key={reference.id} className="relative size-10 overflow-hidden rounded-full border-2 border-white bg-[#f6f4ee]"><Image src={`/api/settings/character-references/${reference.id}/content`} alt={`${character.name} reference ${index + 1}`} fill sizes="40px" className="object-cover" unoptimized /></span>)}</span>
        <span className="min-w-0"><span className="flex items-center gap-2 truncate text-sm font-bold"><UserRoundCheck size={17} />{character.name}</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">{character.references.length} reference image{character.references.length === 1 ? "" : "s"} saved in Settings.</span></span>
      </span>
      <input type="checkbox" role="switch" aria-label={`Use ${character.name} reference images`} checked={selection.characterIds.includes(character.id)} disabled={disabled} onChange={(event) => onChange({ ...selection, characterIds: event.target.checked ? [...selection.characterIds, character.id] : selection.characterIds.filter((id) => id !== character.id) })} className="size-5 shrink-0 accent-[var(--teal)]" />
    </label>)}</div>}

    <LocationReferenceRows locations={locations} choices={selection.locations} onChange={(next) => onChange({ ...selection, locations: next })} disabled={disabled} sharedOnly={sharedLocationImagesOnly} />

    <label onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); if (!disabled) addFiles([...event.dataTransfer.files]); }} className={`mt-3 flex min-h-28 items-center justify-center border border-dashed border-[#9ca69d] bg-[#f6f4ee] px-4 text-center ${disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-[var(--teal)]"}`}>
      <span><Upload className="mx-auto mb-2 text-[var(--teal)]" size={24} /><strong className="block text-sm">Drop or choose reference images</strong></span>
      <input className="sr-only" type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={disabled} onChange={(event) => { addFiles([...(event.target.files ?? [])]); event.target.value = ""; }} />
    </label>

    {selection.files.length > 0 && <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
      {selection.files.map((reference, index) => <div key={reference.id} className="relative aspect-square overflow-hidden border border-[var(--line)] bg-[#f6f4ee]">
        <Image src={reference.preview} alt={`Reference ${index + 1}`} fill sizes="(max-width: 640px) 50vw, 220px" className="object-cover" unoptimized />
        <button type="button" onClick={() => removeFile(reference.id)} title="Remove reference" aria-label={`Remove reference ${index + 1}`} className="absolute right-2 top-2 grid size-9 place-items-center rounded-md bg-white text-[var(--foreground)] shadow-sm"><Trash2 size={16} /></button>
      </div>)}
    </div>}

    {assets.length > 0 && <fieldset className="mt-4" disabled={disabled}>
      <details open={outputsOpen} onToggle={(event) => setOutputsOpen(event.currentTarget.open)} className="border border-[var(--line)] bg-white">
        <summary className="cursor-pointer p-3 text-sm font-bold">Or use image outputs <span className="text-xs font-normal text-[var(--muted)]">({selection.assetIds.length ? `${selection.assetIds.length} selected of ${assets.length}` : `${assets.length} available`})</span></summary>
        <div className="grid max-h-80 gap-2 overflow-y-auto border-t border-[var(--line)] p-3 sm:grid-cols-2">{assets.map((asset) => {
          const checked = selection.assetIds.includes(asset.id);
          return <label key={asset.id} className="flex min-w-0 items-center gap-3 border border-[var(--line)] bg-white p-2 text-xs">
            <input type="checkbox" checked={checked} disabled={!checked && count >= limit} onChange={(event) => onChange({ ...selection, assetIds: event.target.checked ? [...selection.assetIds, asset.id] : selection.assetIds.filter((id) => id !== asset.id) })} />
            <span className="relative size-10 shrink-0 overflow-hidden bg-[#f6f4ee]"><Image src={asset.contentUrl} alt="" fill sizes="40px" className="object-cover" unoptimized /></span>
            <span className="truncate">{asset.filename}</span>
          </label>;
        })}</div>
      </details>
    </fieldset>}

    {disabledReason && <p className="mt-3 text-xs leading-5 text-[var(--muted)]">{disabledReason}</p>}
    {error && <p role="alert" className="mt-3 text-sm font-semibold text-[var(--accent)]">{error}</p>}
  </section>;
}
