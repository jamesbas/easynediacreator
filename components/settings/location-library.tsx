"use client";

import { ArrowDown, ArrowUp, ClipboardPaste, ImagePlus, LayoutGrid, MapPin, Plus, Save, Trash2 } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { composeLocationPrompt, LOCATION_KINDS, MAX_LOCATIONS, MAX_LOCATION_DESCRIPTION_LENGTH, MAX_LOCATION_NAME_LENGTH, MAX_LOCATION_REFERENCES, MAX_LOCATION_VIEWPOINTS, MAX_VIEWPOINT_LABEL_LENGTH, MAX_VIEWPOINT_REFERENCES, MAX_VIEWPOINT_TEXT_LENGTH, parseShotTable, ROOM_GRID_LABELS, type LinkedLora, type LocationKind, type LocationReferenceSummary, type LocationSummary } from "@/lib/location-prompt";
import { cleanLinkedLoras, LinkedLoraEditor } from "./linked-lora-editor";

const KIND_LABELS: Record<LocationKind, string> = { location: "Location", object: "Object" };
const inputClass = "mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 font-normal outline-none focus:border-[var(--teal)]";
const textareaClass = "mt-1 w-full resize-y rounded-md border border-[#b8beb7] bg-white p-3 text-sm font-normal leading-6 outline-none focus:border-[var(--teal)]";
const smallButton = "inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-xs font-bold hover:border-[var(--teal)] disabled:cursor-not-allowed disabled:opacity-50";

type Send = (request: Promise<Response>, done: string) => Promise<boolean>;
type ViewpointDraft = { id: string; label: string; framing: string; detail: string };

/** Reusable places and things, each with a base description, optional viewpoints, linked LoRAs and reference images. */
export function LocationLibrary({ initialLocations }: { initialLocations: LocationSummary[] }) {
  const [locations, setLocations] = useState(initialLocations);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<LocationKind>("location");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  const send: Send = async (request, done) => {
    setBusy(true); setError(""); setStatus("");
    try {
      const response = await request;
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? "Locations could not be updated."); return false; }
      setLocations(result.locations);
      setStatus(done);
      return true;
    } finally {
      setBusy(false);
    }
  };

  return <div className="mt-5 space-y-5">
    {locations.map((location) => <LocationCard key={location.id} location={location} busy={busy} send={send} />)}

    <form onSubmit={async (event) => {
      event.preventDefault();
      if (await send(fetch("/api/settings/locations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: newName.trim(), kind: newKind }) }), `${KIND_LABELS[newKind]} added.`)) setNewName("");
    }} className="flex flex-wrap items-end gap-3 border border-dashed border-[#9ca69d] bg-[#f6f4ee] p-5">
      <label className="min-w-56 flex-1 text-sm font-bold">New location or object name
        <input value={newName} onChange={(event) => setNewName(event.target.value)} maxLength={MAX_LOCATION_NAME_LENGTH} placeholder="Lewes bedroom, red convertible..." required className={inputClass} />
      </label>
      <label className="text-sm font-bold">Type
        <select value={newKind} onChange={(event) => setNewKind(event.target.value as LocationKind)} className={inputClass}>{LOCATION_KINDS.map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}</select>
      </label>
      <button type="submit" disabled={busy || locations.length >= MAX_LOCATIONS} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-[var(--teal)] px-4 text-sm font-bold text-white disabled:opacity-60"><Plus size={16} />Add</button>
      <span className="text-xs font-bold text-[var(--muted)]">{locations.length}/{MAX_LOCATIONS}</span>
    </form>

    {status && <p role="status" className="text-sm font-semibold text-[var(--teal)]">{status}</p>}
    {error && <p role="alert" className="text-sm font-semibold text-[var(--accent)]">{error}</p>}
  </div>;
}

function editable(location: LocationSummary) {
  return { name: location.name, kind: location.kind, description: location.description, viewpoints: location.viewpoints.map(({ id, label, framing, detail }) => ({ id, label, framing, detail })), loras: location.loras };
}

function LocationCard({ location, busy, send }: { location: LocationSummary; busy: boolean; send: Send }) {
  const [name, setName] = useState(location.name);
  const [kind, setKind] = useState<LocationKind>(location.kind);
  const [description, setDescription] = useState(location.description);
  const [viewpoints, setViewpoints] = useState<ViewpointDraft[]>(() => editable(location).viewpoints);
  const [loras, setLoras] = useState<LinkedLora[]>(location.loras);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasted, setPasted] = useState("");
  const [note, setNote] = useState("");
  const dirty = JSON.stringify({ name, kind, description, viewpoints, loras }) !== JSON.stringify(editable(location));
  const savedViewpoints = new Map(location.viewpoints.map((viewpoint) => [viewpoint.id, viewpoint]));
  const noun = KIND_LABELS[kind].toLowerCase();

  const upload = (file: File, viewpointId?: string) => {
    const body = new FormData();
    body.set("image", file);
    body.set("locationId", location.id);
    if (viewpointId) body.set("viewpointId", viewpointId);
    return send(fetch("/api/settings/location-references", { method: "POST", body }), "Reference image saved.");
  };
  const removeReference = (id: string) => send(fetch(`/api/settings/location-references/${id}`, { method: "DELETE" }), "Reference image removed.");

  const updateViewpoint = (id: string, change: Partial<ViewpointDraft>) => setViewpoints((current) => current.map((viewpoint) => (viewpoint.id === id ? { ...viewpoint, ...change } : viewpoint)));
  const moveViewpoint = (index: number, direction: -1 | 1) => setViewpoints((current) => { const next = [...current]; [next[index], next[index + direction]] = [next[index + direction], next[index]]; return next; });
  const removeViewpoint = (viewpoint: ViewpointDraft) => {
    const images = savedViewpoints.get(viewpoint.id)?.references.length ?? 0;
    if (images && !confirm(`Remove ${viewpoint.label || "this viewpoint"}? Its ${images} reference image${images === 1 ? "" : "s"} will be deleted when you save.`)) return;
    setViewpoints((current) => current.filter((candidate) => candidate.id !== viewpoint.id));
  };
  /** Rows whose label already exists replace its text; the rest are appended, up to the limit. */
  const mergeViewpoints = (rows: { label: string; framing: string; detail: string }[], keepText: boolean) => {
    let skipped = 0;
    const next = [...viewpoints];
    for (const row of rows) {
      const existing = next.findIndex((viewpoint) => viewpoint.label.trim().toLocaleLowerCase() === row.label.toLocaleLowerCase());
      if (existing >= 0) { if (!keepText) next[existing] = { ...next[existing], framing: row.framing, detail: row.detail }; continue; }
      if (next.length >= MAX_LOCATION_VIEWPOINTS) { skipped += 1; continue; }
      next.push({ id: crypto.randomUUID(), ...row });
    }
    setViewpoints(next);
    setNote(skipped ? `${skipped} row${skipped === 1 ? " was" : "s were"} left out: keep at most ${MAX_LOCATION_VIEWPOINTS} viewpoints.` : "");
  };

  return <section className="border border-[var(--line)] bg-[var(--surface)] p-5 sm:p-6">
    <form onSubmit={async (event) => {
      event.preventDefault();
      const body = { name: name.trim(), kind, description, loras: cleanLinkedLoras(loras), viewpoints: viewpoints.map((viewpoint) => ({ ...viewpoint, label: viewpoint.label.trim() })) };
      if (await send(fetch(`/api/settings/locations/${location.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), `${KIND_LABELS[kind]} saved.`)) { setLoras(body.loras); setViewpoints(body.viewpoints); }
    }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="min-w-56 flex-1 text-sm font-bold">Name
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={MAX_LOCATION_NAME_LENGTH} required className={inputClass} />
        </label>
        <label className="text-sm font-bold">Type
          <select value={kind} onChange={(event) => setKind(event.target.value as LocationKind)} className={inputClass}>{LOCATION_KINDS.map((choice) => <option key={choice} value={choice}>{KIND_LABELS[choice]}</option>)}</select>
        </label>
        <button type="button" disabled={busy} onClick={() => { if (confirm(`Delete ${location.name} and its reference images?`)) void send(fetch(`/api/settings/locations/${location.id}`, { method: "DELETE" }), `${location.name} removed.`); }} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-sm font-bold text-[var(--accent)] disabled:opacity-60"><Trash2 size={16} />Delete</button>
      </div>
      <label className="mt-5 block text-sm font-bold">Base description
        <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={5} maxLength={MAX_LOCATION_DESCRIPTION_LENGTH} placeholder={`[Trigger] Describe the ${noun}: what is always visible, materials, colours...`} className={`${textareaClass} mt-2 p-4`} />
      </label>
      <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Include the LoRA trigger word here. Write <code>{"{focal point}"}</code> for a blank you fill in when inserting. {description.length.toLocaleString()} / {MAX_LOCATION_DESCRIPTION_LENGTH.toLocaleString()}</p>

      <fieldset className="mt-6 border-t border-[var(--line)] pt-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <legend className="text-sm font-bold">Viewpoints</legend>
            <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Optional camera positions. Inserting one gives its framing line, then the base description, then its extra detail.</p>
          </div>
          <span className="shrink-0 text-xs font-bold text-[var(--muted)]">{viewpoints.length}/{MAX_LOCATION_VIEWPOINTS}</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" disabled={viewpoints.length >= MAX_LOCATION_VIEWPOINTS} onClick={() => setViewpoints((current) => [...current, { id: crypto.randomUUID(), label: "", framing: "", detail: "" }])} className={smallButton}><Plus size={15} />Add viewpoint</button>
          <button type="button" disabled={viewpoints.length >= MAX_LOCATION_VIEWPOINTS} onClick={() => mergeViewpoints(ROOM_GRID_LABELS.map((label) => ({ label, framing: "", detail: "" })), true)} className={smallButton}><LayoutGrid size={15} />Add 3×3 room grid</button>
          <button type="button" aria-expanded={pasteOpen} onClick={() => setPasteOpen((current) => !current)} className={smallButton}><ClipboardPaste size={15} />Paste shot table</button>
        </div>
        {pasteOpen && <div className="mt-3 rounded-md border border-[var(--line)] bg-[#f6f4ee] p-3">
          <label className="block text-xs font-bold">Rows of: shot, framing line, extra detail. Paste from a spreadsheet (tab-separated) or a Markdown table.
            <textarea value={pasted} onChange={(event) => setPasted(event.target.value)} rows={6} placeholder={"Wide left\tWide three-quarter shot from the left foot corner...\tThe beige tufted bench sits at the foot of the bed."} className={`${textareaClass} font-mono text-xs`} />
          </label>
          <p className="mt-1 text-xs leading-5 text-[var(--muted)]">Rows matching an existing viewpoint name replace its text. A bracketed phrase with a space, like [focal point], becomes a fill-in blank.</p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => { setPasteOpen(false); setPasted(""); }} className={smallButton}>Cancel</button>
            <button type="button" disabled={!parseShotTable(pasted).length} onClick={() => { mergeViewpoints(parseShotTable(pasted), false); setPasteOpen(false); setPasted(""); }} className="inline-flex min-h-10 items-center gap-2 rounded-md bg-[var(--teal)] px-3 text-xs font-bold text-white disabled:opacity-50">Import {parseShotTable(pasted).length || ""} row{parseShotTable(pasted).length === 1 ? "" : "s"}</button>
          </div>
        </div>}
        {note && <p role="status" className="mt-2 text-xs font-semibold text-[var(--accent)]">{note}</p>}
        <ol className="mt-4 space-y-3">{viewpoints.map((viewpoint, index) => {
          const saved = savedViewpoints.get(viewpoint.id);
          return <li key={viewpoint.id} className="rounded-md border border-[var(--line)] bg-white p-3">
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-40 flex-1 text-xs font-bold">Viewpoint name
                <input value={viewpoint.label} onChange={(event) => updateViewpoint(viewpoint.id, { label: event.target.value })} maxLength={MAX_VIEWPOINT_LABEL_LENGTH} required placeholder="Wide left" className="mt-1 min-h-10 w-full rounded-md border border-[#b8beb7] bg-white px-2 text-sm font-normal outline-none focus:border-[var(--teal)]" />
              </label>
              <span className="flex gap-1">
                <button type="button" aria-label={`Move ${viewpoint.label || `viewpoint ${index + 1}`} up`} disabled={index === 0} onClick={() => moveViewpoint(index, -1)} className="grid size-10 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40"><ArrowUp size={15} /></button>
                <button type="button" aria-label={`Move ${viewpoint.label || `viewpoint ${index + 1}`} down`} disabled={index === viewpoints.length - 1} onClick={() => moveViewpoint(index, 1)} className="grid size-10 place-items-center rounded-md border border-[var(--line)] disabled:opacity-40"><ArrowDown size={15} /></button>
                <button type="button" aria-label={`Remove ${viewpoint.label || `viewpoint ${index + 1}`}`} onClick={() => removeViewpoint(viewpoint)} className="grid size-10 place-items-center rounded-md border border-[var(--line)] text-[var(--accent)] hover:bg-[#f7e1dc]"><Trash2 size={15} /></button>
              </span>
            </div>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              <label className="block text-xs font-bold">Framing line
                <textarea value={viewpoint.framing} onChange={(event) => updateViewpoint(viewpoint.id, { framing: event.target.value })} rows={2} maxLength={MAX_VIEWPOINT_TEXT_LENGTH} placeholder="Wide three-quarter shot from the left foot corner..." className={textareaClass} />
              </label>
              <label className="block text-xs font-bold">Extra detail
                <textarea value={viewpoint.detail} onChange={(event) => updateViewpoint(viewpoint.id, { detail: event.target.value })} rows={2} maxLength={MAX_VIEWPOINT_TEXT_LENGTH} placeholder="What is seen only from here..." className={textareaClass} />
              </label>
            </div>
            <details className="mt-2 text-xs"><summary className="cursor-pointer font-bold text-[var(--muted)]">Preview inserted text</summary><p className="mt-1 rounded-md bg-[#f6f4ee] p-2 leading-5 text-[var(--muted)]">{composeLocationPrompt(description, viewpoint) || "Nothing yet."}</p></details>
            {saved
              ? <ReferenceStrip label={`${viewpoint.label || "Viewpoint"} images`} hint="Sent only with this viewpoint." references={saved.references} max={MAX_VIEWPOINT_REFERENCES} busy={busy} name={`${location.name} ${saved.label}`} onUpload={(file) => upload(file, viewpoint.id)} onRemove={removeReference} />
              : <p className="mt-2 text-xs text-[var(--muted)]">Save to add images for this viewpoint.</p>}
          </li>;
        })}</ol>
      </fieldset>

      <LinkedLoraEditor loras={loras} onChange={setLoras} noun={noun} />

      <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
        {dirty && <span className="text-xs font-bold text-[#9b7100]">Unsaved changes</span>}
        <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-md bg-[var(--teal)] px-4 text-sm font-bold text-white disabled:opacity-60"><Save size={16} />Save {noun}</button>
      </div>
    </form>

    <div className="mt-6 border-t border-[var(--line)] pt-5">
      <ReferenceStrip label="Shared reference images" hint={`Photographs of this ${noun} from any angle, sent whenever it is switched on in Create Image or Edit Image.`} references={location.references} max={MAX_LOCATION_REFERENCES} busy={busy} name={location.name} onUpload={(file) => upload(file)} onRemove={removeReference} large />
    </div>
  </section>;
}

function ReferenceStrip({ label, hint, references, max, busy, name, onUpload, onRemove, large }: { label: string; hint: string; references: LocationReferenceSummary[]; max: number; busy: boolean; name: string; onUpload: (file: File) => Promise<boolean>; onRemove: (id: string) => Promise<boolean>; large?: boolean }) {
  const full = references.length >= max;
  return <div className={large ? "" : "mt-3 border-t border-dashed border-[var(--line)] pt-3"}>
    <div className="flex items-start justify-between gap-4">
      <div>
        <h4 className={`flex items-center gap-2 font-bold ${large ? "text-sm" : "text-xs"}`}>{large ? <MapPin size={16} /> : null}{label}</h4>
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{hint}</p>
      </div>
      <span className="shrink-0 text-xs font-bold text-[var(--muted)]">{references.length}/{max}</span>
    </div>
    <div className={`mt-3 grid gap-3 ${large ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3 sm:grid-cols-5"}`}>
      {references.map((reference, index) => <div key={reference.id} className="relative aspect-square overflow-hidden border border-[var(--line)] bg-[#f6f4ee]">
        <Image src={`/api/settings/location-references/${reference.id}/content`} alt={`${name} reference ${index + 1}`} fill sizes="(max-width: 640px) 50vw, 200px" className="object-cover" unoptimized />
        <button type="button" disabled={busy} onClick={() => void onRemove(reference.id)} title="Remove reference" aria-label={`Remove ${name} reference ${index + 1}`} className="absolute right-1 top-1 grid size-8 place-items-center rounded-md bg-white text-[var(--foreground)] shadow-sm disabled:opacity-60"><Trash2 size={14} /></button>
      </div>)}
      {!full && <label onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const [file] = [...event.dataTransfer.files].filter((item) => item.type.startsWith("image/")); if (file && !busy) void onUpload(file); }} className={`flex aspect-square flex-col items-center justify-center border border-dashed border-[#9ca69d] bg-[#f6f4ee] p-2 text-center ${busy ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-[var(--teal)]"}`}>
        <ImagePlus className="text-[var(--teal)]" size={20} />
        <span className="mt-1 text-[0.68rem] font-bold leading-4">Drop or choose</span>
        <input className="sr-only" type="file" accept="image/jpeg,image/png,image/webp" aria-label={`Add image to ${name}`} disabled={busy} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void onUpload(file); }} />
      </label>}
    </div>
  </div>;
}
