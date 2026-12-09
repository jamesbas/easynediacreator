"use client";

import { MapPin } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { insertCharacterPrompt } from "@/lib/character-prompt";
import { composeLocationPrompt, findPlaceholders, locationReferenceIds, matchLinkedLoras, type LinkedLora, type LocationSummary } from "@/lib/location-prompt";

/**
 * Drops a saved location or object into the prompt at the caret: the chosen
 * viewpoint's framing line, the base description, then the viewpoint's extra
 * detail, with any `{blank}` filled in. It can also switch on the linked LoRAs
 * this model has and attach the location's reference images.
 */
export function InsertLocationButton({ locations, prompt, textarea, disabled, loraNames, referencesUnavailable, onInsert, onOverflow, onAddLoras, onAttachReferences }: {
  locations: LocationSummary[];
  prompt: string;
  textarea: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
  /** LoRAs the current model can load by hand. */
  loraNames: string[];
  /** Why reference images cannot be attached right now, if they cannot. */
  referencesUnavailable?: string;
  onInsert: (value: string) => void;
  onOverflow: (message: string) => void;
  onAddLoras: (loras: LinkedLora[]) => void;
  onAttachReferences: (locationId: string, viewpointId?: string) => void;
}) {
  const described = locations.filter((location) => location.description.trim() || location.viewpoints.length);
  const [open, setOpen] = useState(false);
  const [locationId, setLocationId] = useState("");
  const [viewpointId, setViewpointId] = useState("");
  const [fills, setFills] = useState<Record<string, string>>({});
  const [addLoras, setAddLoras] = useState(true);
  const [attach, setAttach] = useState(true);
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const location = described.find((candidate) => candidate.id === locationId) ?? described[0];
  const viewpoint = location?.viewpoints.find((candidate) => candidate.id === viewpointId);
  const raw = location ? composeLocationPrompt(location.description, viewpoint) : "";
  const blanks = findPlaceholders(raw);
  const text = location ? composeLocationPrompt(location.description, viewpoint, fills) : "";
  const loras = location ? matchLinkedLoras(location.loras, loraNames) : [];
  const referenceCount = location ? locationReferenceIds(location, viewpoint?.id).length : 0;
  const className = "inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-xs font-bold hover:border-[var(--teal)] disabled:opacity-50";
  const choiceClass = (active: boolean) => `min-h-9 rounded-md border px-2 text-xs font-bold ${active ? "border-[var(--teal)] bg-[var(--teal)] text-white" : "border-[var(--line)] bg-white hover:border-[var(--teal)]"}`;

  const insert = () => {
    if (!location || !text) return;
    const element = textarea.current;
    const inserted = insertCharacterPrompt(prompt, text, element?.selectionStart, element?.selectionEnd);
    if (inserted.value.length > 4000) { onOverflow("The location description would exceed the 4,000-character prompt limit."); return; }
    onInsert(inserted.value);
    if (addLoras && loras.length) onAddLoras(loras);
    if (attach && referenceCount && !referencesUnavailable) onAttachReferences(location.id, viewpoint?.id);
    setOpen(false);
    requestAnimationFrame(() => { element?.focus(); element?.setSelectionRange(inserted.cursor, inserted.cursor); });
  };

  return <div ref={container} className="relative" onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
    <button type="button" disabled={disabled || !described.length} title={described.length ? undefined : "Describe a location or object in Settings first."} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((current) => !current)} className={className}><MapPin size={16} />Insert location</button>
    {open && location && <div role="dialog" aria-label="Insert location" className="absolute right-0 z-20 mt-1 w-[min(24rem,calc(100vw-2rem))] space-y-4 border border-[var(--line)] bg-white p-4 text-left shadow-lg">
      {described.length > 1 && <label className="block text-xs font-bold">Location or object
        <select value={location.id} onChange={(event) => { setLocationId(event.target.value); setViewpointId(""); setFills({}); }} className="mt-1 min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-sm font-normal">{described.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}</select>
      </label>}
      {location.viewpoints.length > 0 && <fieldset>
        <legend className="text-xs font-bold">Viewpoint</legend>
        <div className="mt-1 grid grid-cols-3 gap-1">
          <button type="button" aria-pressed={!viewpoint} onClick={() => setViewpointId("")} className={`col-span-3 ${choiceClass(!viewpoint)}`}>Base description only</button>
          {location.viewpoints.map((candidate) => <button key={candidate.id} type="button" aria-pressed={viewpoint?.id === candidate.id} onClick={() => setViewpointId(candidate.id)} className={choiceClass(viewpoint?.id === candidate.id)}>{candidate.label}</button>)}
        </div>
      </fieldset>}
      {blanks.map((blank) => <label key={blank} className="block text-xs font-bold">Fill in “{blank}”
        <input value={fills[blank] ?? ""} onChange={(event) => setFills((current) => ({ ...current, [blank]: event.target.value }))} maxLength={200} placeholder="Leave blank to keep the placeholder" className="mt-1 min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-sm font-normal" />
      </label>)}
      <p aria-label="Preview" className="max-h-36 overflow-y-auto rounded-md bg-[#f6f4ee] p-3 text-xs leading-5 text-[var(--muted)]">{text || "Nothing to insert yet."}</p>
      {location.loras.length > 0 && (loras.length
        ? <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={addLoras} onChange={(event) => setAddLoras(event.target.checked)} className="mt-0.5 accent-[var(--teal)]" /><span>Add LoRA{loras.length === 1 ? "" : "s"}: <strong className="break-all">{loras.map((lora) => `${lora.name} (${lora.strength})`).join(", ")}</strong></span></label>
        : <p className="text-xs text-[var(--muted)]">The linked LoRA is not available for this model.</p>)}
      {referenceCount > 0 && (referencesUnavailable
        ? <p className="text-xs text-[var(--muted)]">{referenceCount} reference image{referenceCount === 1 ? "" : "s"} saved, but this model cannot use them.</p>
        : <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={attach} onChange={(event) => setAttach(event.target.checked)} className="accent-[var(--teal)]" />Attach {referenceCount} reference image{referenceCount === 1 ? "" : "s"}</label>)}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} className="min-h-10 rounded-md border border-[var(--line)] px-3 text-xs font-bold">Cancel</button>
        <button type="button" disabled={!text} onClick={insert} className="min-h-10 rounded-md bg-[var(--teal)] px-3 text-xs font-bold text-white disabled:opacity-50">Insert</button>
      </div>
    </div>}
  </div>;
}
