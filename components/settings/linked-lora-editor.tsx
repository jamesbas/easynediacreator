"use client";

import { Plus, Trash2 } from "lucide-react";
import { MAX_LINKED_LORAS, type LinkedLora } from "@/lib/location-prompt";

/** Rendered once on the Settings page; every linked-LoRA field suggests from it. */
export const LORA_SUGGESTIONS_ID = "lora-suggestions";

export function LoraSuggestions({ names }: { names: string[] }) {
  return names.length ? <datalist id={LORA_SUGGESTIONS_ID}>{names.map((name) => <option key={name} value={name} />)}</datalist> : null;
}

/** LoRA files a saved character or location offers to switch on when it is inserted into a prompt. */
export function LinkedLoraEditor({ loras, onChange, noun }: { loras: LinkedLora[]; onChange: (next: LinkedLora[]) => void; noun: string }) {
  const update = (index: number, change: Partial<LinkedLora>) => onChange(loras.map((item, position) => (position === index ? { ...item, ...change } : item)));
  return <fieldset className="mt-6 border-t border-[var(--line)] pt-5">
    <div className="flex items-start justify-between gap-3">
      <div>
        <legend className="text-sm font-bold">Linked LoRAs</legend>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Optional. Offered when you insert this {noun}, if the selected model has a LoRA with this file name.</p>
      </div>
      <span className="shrink-0 text-xs font-bold text-[var(--muted)]">{loras.length}/{MAX_LINKED_LORAS}</span>
    </div>
    <div className="mt-3 space-y-2">{loras.map((lora, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_84px_40px] gap-2">
      <label className="min-w-0"><span className="sr-only">LoRA {index + 1} file</span><input value={lora.name} list={LORA_SUGGESTIONS_ID} onChange={(event) => update(index, { name: event.target.value })} maxLength={255} placeholder="MyLoRA.safetensors" className="min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-xs outline-none focus:border-[var(--teal)]" /></label>
      <label><span className="sr-only">LoRA {index + 1} strength</span><input type="number" min="-10" max="10" step="0.05" value={lora.strength} onChange={(event) => update(index, { strength: Number(event.target.value) })} className="min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-xs" /></label>
      <button type="button" aria-label={`Remove linked LoRA ${index + 1}`} onClick={() => onChange(loras.filter((_, position) => position !== index))} className="grid size-10 place-items-center rounded-md border border-[var(--line)] hover:bg-[#f7e1dc]"><Trash2 size={15} /></button>
    </div>)}</div>
    <button type="button" disabled={loras.length >= MAX_LINKED_LORAS} onClick={() => onChange([...loras, { name: "", strength: 1 }])} className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-xs font-bold hover:border-[var(--teal)] disabled:cursor-not-allowed disabled:opacity-50"><Plus size={15} />Link a LoRA</button>
  </fieldset>;
}

/** Drops unnamed rows and stray whitespace before saving. */
export function cleanLinkedLoras(loras: LinkedLora[]) {
  return loras.filter((lora) => lora.name.trim()).map((lora) => ({ name: lora.name.trim(), strength: lora.strength }));
}
