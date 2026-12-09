"use client";

import { UserRoundPlus } from "lucide-react";
import { useState, type RefObject } from "react";
import { insertCharacterPrompt, type CharacterSummary } from "@/lib/character-prompt";
import { matchLinkedLoras, type LinkedLora } from "@/lib/location-prompt";

/**
 * Drops a saved character description into the prompt at the caret, or appends it
 * when the field is unfocused. With more than one described character the button
 * opens a menu so a prompt can be built from several of them. A character's linked
 * LoRAs that the current model can load are switched on as it is inserted.
 */
export function InsertCharacterButton({ characters, prompt, textarea, disabled, limit = 4000, loraNames = [], onInsert, onOverflow, onAddLoras }: { characters: CharacterSummary[]; prompt: string; textarea: RefObject<HTMLTextAreaElement | null>; disabled?: boolean; limit?: number; loraNames?: string[]; onInsert: (value: string) => void; onOverflow: (message: string) => void; onAddLoras?: (loras: LinkedLora[]) => void }) {
  const [open, setOpen] = useState(false);
  const described = characters.filter((character) => character.prompt.trim());
  const className = "inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-xs font-bold hover:border-[var(--teal)] disabled:opacity-50";
  const linked = (character: CharacterSummary) => (onAddLoras ? matchLinkedLoras(character.loras ?? [], loraNames) : []);

  const insert = (character: CharacterSummary) => {
    const element = textarea.current;
    const inserted = insertCharacterPrompt(prompt, character.prompt, element?.selectionStart, element?.selectionEnd);
    if (inserted.value.length > limit) { onOverflow(`The character prompt would exceed the ${limit.toLocaleString()}-character limit.`); return; }
    onInsert(inserted.value);
    const loras = linked(character);
    if (loras.length) onAddLoras?.(loras);
    requestAnimationFrame(() => { element?.focus(); element?.setSelectionRange(inserted.cursor, inserted.cursor); });
  };

  if (described.length < 2) return <button type="button" disabled={disabled || !described.length} title={described[0] && linked(described[0]).length ? `Also adds ${linked(described[0]).map((lora) => lora.name).join(", ")}` : undefined} onClick={() => insert(described[0])} className={className}><UserRoundPlus size={16} />Insert character</button>;

  return <div className="relative" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
    <button type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((current) => !current)} className={className}><UserRoundPlus size={16} />Insert character</button>
    {open && <ul role="menu" className="absolute right-0 z-20 mt-1 max-h-64 min-w-52 overflow-y-auto border border-[var(--line)] bg-white py-1 shadow-lg">
      {described.map((character) => {
        const loras = linked(character);
        return <li key={character.id}>
          <button type="button" role="menuitem" title={loras.length ? `Also adds ${loras.map((lora) => lora.name).join(", ")}` : undefined} onClick={() => { insert(character); setOpen(false); }} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs font-bold hover:bg-[#f6f4ee]"><span className="truncate">{character.name}</span>{loras.length > 0 && <span className="shrink-0 rounded bg-[#e6f1ee] px-1.5 py-0.5 text-[0.65rem] text-[var(--teal)]">+ LoRA</span>}</button>
        </li>;
      })}
    </ul>}
  </div>;
}
