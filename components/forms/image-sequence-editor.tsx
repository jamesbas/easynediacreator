"use client";

import { ArrowDown, ArrowUp, ListOrdered, MapPin } from "lucide-react";
import { useRef } from "react";
import type { CharacterSummary } from "@/lib/character-prompt";
import { MAX_SEQUENCE_CONCEPT_CHARS } from "@/lib/image-sequence";
import type { LinkedLora, LocationSummary } from "@/lib/location-prompt";
import { InsertCharacterButton } from "./insert-character-button";
import { usePromptEngineActivity } from "./use-prompt-engine-activity";

export type SequenceSummaryItem = { label: string; value: string };

/**
 * The Image sequence half of Create Image: one concept in, an ordered set of
 * editable prompts out. State lives in the form so the shared model and
 * settings controls drive both modes. Saved characters can be inserted into
 * the concept, and a saved location lets the planner pick one of its
 * viewpoints for each frame.
 */
export function ImageSequenceEditor({ concept, onConceptChange, imageCount, onImageCountChange, limit, enhancerEnabled, characters = [], loraNames, onAddLoras, onError, locations = [], locationId = "", onLocationChange, prompts, viewpoints, stale, drafting, draftDisabledReason, issues, summary, writerModel, onDraft, onPromptChange, onMove }: {
  concept: string;
  onConceptChange: (value: string) => void;
  imageCount: number;
  onImageCountChange: (value: number) => void;
  limit: number;
  enhancerEnabled: boolean;
  characters?: CharacterSummary[];
  loraNames?: string[];
  onAddLoras?: (loras: LinkedLora[]) => void;
  onError?: (message: string) => void;
  locations?: LocationSummary[];
  locationId?: string;
  onLocationChange?: (id: string) => void;
  prompts?: string[];
  /** The viewpoint chosen for each frame, when the draft used a location. */
  viewpoints?: string[];
  stale: boolean;
  drafting: boolean;
  draftDisabledReason?: string;
  issues: string[];
  summary: SequenceSummaryItem[];
  writerModel?: string;
  onDraft: () => void;
  onPromptChange: (index: number, value: string) => void;
  onMove: (index: number, direction: -1 | 1) => void;
}) {
  const counts = Array.from({ length: Math.max(0, limit - 1) }, (_, index) => index + 2);
  const buttonClass = "inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-xs font-bold hover:border-[var(--teal)] disabled:cursor-not-allowed disabled:opacity-50";
  const described = locations.filter((location) => location.description.trim() || location.viewpoints.length);
  const location = described.find((candidate) => candidate.id === locationId);
  const conceptRef = useRef<HTMLTextAreaElement>(null);
  const engineStatus = usePromptEngineActivity(drafting);
  return <div className="space-y-5">
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <label htmlFor="sequence-concept" className="block text-sm font-bold">Concept</label>
        {characters.length > 0 && <InsertCharacterButton characters={characters} prompt={concept} textarea={conceptRef} limit={MAX_SEQUENCE_CONCEPT_CHARS} loraNames={loraNames} onAddLoras={onAddLoras} onInsert={onConceptChange} onOverflow={(message) => onError?.(message)} />}
      </div>
      <textarea ref={conceptRef} id="sequence-concept" name="concept" maxLength={4000} rows={5} value={concept} onChange={(event) => onConceptChange(event.target.value)} placeholder="Describe what happens across the images, in order: the subject, the setting, the camera, and how the scene changes from first to last." className="w-full resize-y rounded-md border border-[#b8beb7] bg-white p-4 text-base leading-7 outline-none focus:border-[var(--teal)] focus:ring-2 focus:ring-[#b5d9d3]" />
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <label className="block">
        <span className="mb-2 block text-sm font-bold">Images in sequence</span>
        <select value={imageCount} onChange={(event) => onImageCountChange(Number(event.target.value))} className="min-h-11 rounded-md border border-[#b8beb7] bg-white px-3 outline-none focus:border-[var(--teal)]">{counts.map((count) => <option key={count} value={count}>{count}</option>)}</select>
      </label>
      {described.length > 0 && <label className="block min-w-48 flex-1">
        <span className="mb-2 flex items-center gap-2 text-sm font-bold"><MapPin size={15} />Location</span>
        <select value={location?.id ?? ""} onChange={(event) => onLocationChange?.(event.target.value)} className="min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 outline-none focus:border-[var(--teal)]">
          <option value="">None</option>
          {described.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}{candidate.viewpoints.length ? ` (${candidate.viewpoints.length} views)` : ""}</option>)}
        </select>
      </label>}
      <button type="button" onClick={onDraft} disabled={drafting || Boolean(draftDisabledReason) || !concept.trim()} aria-busy={drafting} className={buttonClass}><ListOrdered size={16} />{drafting ? "Drafting..." : prompts ? "Draft again" : "Draft prompts"}</button>
    </div>
    {location && <p className="-mt-2 text-xs leading-5 text-[var(--muted)]">{location.viewpoints.length ? "The planner picks a viewpoint for each frame; its framing line, the base description and its extra detail lead that frame's prompt." : "The base description leads every frame's prompt."}</p>}
    {engineStatus && <p role="status" className="-mt-2 font-mono text-[0.68rem] text-[var(--muted)]">{engineStatus}</p>}
    {!enhancerEnabled && <p className="text-sm text-[var(--accent)]">Drafting prompts requires a prompt engine. Set LM_STUDIO_BASE_URL to your LM Studio server, or choose WanGP&apos;s engine under Settings → Prompt enhancer, to use Image sequence; Single image works without it.</p>}
    {enhancerEnabled && draftDisabledReason && <p className="text-sm text-[var(--muted)]">{draftDisabledReason}</p>}
    {prompts && <section aria-label="Sequence prompts" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-sm font-bold">Prompts, in order</h2>{writerModel && <span className="font-mono text-[0.68rem] text-[var(--muted)]">Drafted by {writerModel}</span>}</div>
      {stale && <p role="status" className="rounded-md bg-[#f3e8c7] p-3 text-sm text-[#7d5a00]">The concept, image count, model, location or references changed since this draft. Draft again before generating.</p>}
      <ol className="space-y-3">
        {prompts.map((prompt, index) => <li key={index} className="rounded-md border border-[var(--line)] bg-white p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2"><label htmlFor={`sequence-prompt-${index}`} className="text-sm font-bold">Frame {index + 1}</label>{viewpoints?.[index] && <span className="truncate rounded bg-[#e6f1ee] px-2 py-0.5 text-[0.68rem] font-bold text-[var(--teal)]">{viewpoints[index]}</span>}</span>
            <span className="flex gap-1">
              <button type="button" aria-label={`Move frame ${index + 1} up`} disabled={index === 0} onClick={() => onMove(index, -1)} className="grid size-8 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40"><ArrowUp size={15} /></button>
              <button type="button" aria-label={`Move frame ${index + 1} down`} disabled={index === prompts.length - 1} onClick={() => onMove(index, 1)} className="grid size-8 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40"><ArrowDown size={15} /></button>
            </span>
          </div>
          <textarea id={`sequence-prompt-${index}`} value={prompt} maxLength={4000} rows={4} onChange={(event) => onPromptChange(index, event.target.value)} className="w-full resize-y rounded-md border border-[#b8beb7] p-3 text-sm leading-6 outline-none focus:border-[var(--teal)]" />
        </li>)}
      </ol>
      {issues.length > 0 && <ul role="alert" className="list-disc space-y-1 pl-5 text-sm font-semibold text-[var(--accent)]">{issues.map((issue) => <li key={issue}>{issue}</li>)}</ul>}
      <div className="rounded-md border border-[var(--line)] bg-[#f6f5f0] p-3">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-[var(--muted)]">Every image uses</h3>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">{summary.map((item) => <div key={item.label} className="contents"><dt className="font-semibold">{item.label}</dt><dd className="break-words text-[var(--muted)]">{item.value}</dd></div>)}</dl>
      </div>
    </section>}
  </div>;
}
