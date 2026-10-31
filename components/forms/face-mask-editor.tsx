"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";

type Props = {
  sourceUrl: string;
  initialMaskUrl?: string;
  suggestion?: boolean;
  onSave: (mask: Blob) => void;
  onRemove: () => void;
  onClose: () => void;
};

export function FaceMaskEditor({ sourceUrl, initialMaskUrl, suggestion, onSave, onRemove, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const source = useRef<HTMLImageElement | null>(null);
  const history = useRef<ImageData[]>([]);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const [brushSize, setBrushSize] = useState(30);
  const [erasing, setErasing] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [undoCount, setUndoCount] = useState(0);
  const [saving, setSaving] = useState(false);

  function repaint() {
    const target = canvas.current;
    const image = source.current;
    const selection = mask.current;
    const context = target?.getContext("2d");
    const maskContext = selection?.getContext("2d", { willReadFrequently: true });
    if (!target || !image || !selection || !context || !maskContext) return;
    context.drawImage(image, 0, 0, target.width, target.height);
    const overlay = maskContext.getImageData(0, 0, selection.width, selection.height);
    for (let index = 0; index < overlay.data.length; index += 4) {
      const selected = overlay.data[index];
      overlay.data[index] = 227;
      overlay.data[index + 1] = 72;
      overlay.data[index + 2] = 45;
      overlay.data[index + 3] = Math.round(selected * 0.55);
    }
    const layer = document.createElement("canvas");
    layer.width = selection.width;
    layer.height = selection.height;
    layer.getContext("2d")?.putImageData(overlay, 0, 0);
    context.drawImage(layer, 0, 0);
  }

  useEffect(() => {
    dialog.current?.showModal();
    let disposed = false;
    async function load() {
      const image = new window.Image();
      image.src = sourceUrl;
      await image.decode();
      const existing = initialMaskUrl ? new window.Image() : undefined;
      if (existing) {
        existing.src = initialMaskUrl!;
        await existing.decode();
        if (existing.naturalWidth !== image.naturalWidth || existing.naturalHeight !== image.naturalHeight) throw new Error("The saved mask does not match this source image.");
      }
      if (disposed || !canvas.current) return;
      const scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
      const target = canvas.current;
      target.width = Math.max(1, Math.round(image.naturalWidth * scale));
      target.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const selection = document.createElement("canvas");
      selection.width = target.width;
      selection.height = target.height;
      const context = selection.getContext("2d", { willReadFrequently: true });
      if (!context || !target.getContext("2d")) throw new Error("Your browser does not support the mask editor.");
      context.fillStyle = "black";
      context.fillRect(0, 0, selection.width, selection.height);
      if (existing) context.drawImage(existing, 0, 0, selection.width, selection.height);
      mask.current = selection;
      source.current = image;
      history.current = [];
      repaint();
      setReady(true);
    }
    void load().catch((failure: unknown) => { if (!disposed) setError(failure instanceof Error ? failure.message : "The source or mask could not be loaded."); });
    return () => { disposed = true; };
  }, [sourceUrl, initialMaskUrl]);

  function checkpoint() {
    const selection = mask.current;
    const context = selection?.getContext("2d");
    if (!selection || !context) return;
    history.current.push(context.getImageData(0, 0, selection.width, selection.height));
    if (history.current.length > 8) history.current.shift();
    setUndoCount(history.current.length);
  }

  function paint(event: PointerEvent<HTMLCanvasElement>, begin: boolean) {
    if (!ready || saving || event.button > 0) return;
    const selection = mask.current;
    const context = selection?.getContext("2d");
    if (!selection || !context || (!begin && !lastPoint.current)) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const point = { x: (event.clientX - bounds.left) * selection.width / bounds.width, y: (event.clientY - bounds.top) * selection.height / bounds.height };
    if (begin) {
      checkpoint();
      event.currentTarget.setPointerCapture(event.pointerId);
      lastPoint.current = point;
    }
    context.strokeStyle = erasing ? "black" : "white";
    context.fillStyle = context.strokeStyle;
    context.lineWidth = brushSize;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(lastPoint.current!.x, lastPoint.current!.y);
    context.lineTo(point.x, point.y);
    context.stroke();
    context.beginPath();
    context.arc(point.x, point.y, brushSize / 2, 0, Math.PI * 2);
    context.fill();
    lastPoint.current = point;
    setError("");
    repaint();
  }

  async function save() {
    setError("");
    const selection = mask.current;
    const image = source.current;
    const context = selection?.getContext("2d");
    if (!selection || !image || !context) return;
    const pixels = context.getImageData(0, 0, selection.width, selection.height).data;
    if (!pixels.some((value, index) => index % 4 === 0 && value > 0)) {
      setError("Paint an area to replace before saving.");
      return;
    }
    setSaving(true);
    try {
      const exported = document.createElement("canvas");
      exported.width = image.naturalWidth;
      exported.height = image.naturalHeight;
      const exportedContext = exported.getContext("2d");
      if (!exportedContext) throw new Error("The mask is too large for this browser.");
      exportedContext.drawImage(selection, 0, 0, exported.width, exported.height);
      const blob = await new Promise<Blob>((resolve, reject) => exported.toBlob((result) => result ? resolve(result) : reject(new Error("The mask could not be exported. Try a smaller source image.")), "image/png"));
      onSave(blob);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The mask could not be saved.");
      setSaving(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby="mask-editor-title" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }} className="m-auto w-[min(96vw,1000px)] max-w-none border border-[var(--line)] bg-[var(--surface)] p-4 backdrop:bg-black/60 sm:p-6">
    <div className="flex items-start justify-between gap-4"><div><h2 id="mask-editor-title" className="text-lg font-bold">Mask the face to replace</h2><p className="mt-1 text-xs leading-5 text-[var(--muted)]">Paint the original face or head. The red overlay is the selected replacement area.</p></div><button type="button" onClick={onClose} disabled={saving} className="min-h-11 px-3 font-bold">Close</button></div>
    {suggestion && <p className="mt-3 text-sm font-bold text-[var(--teal)]">Review this automatic suggestion, correct it if needed, then Save mask to apply it. Closing discards the suggestion.</p>}
    <div className="my-4 flex flex-wrap items-center gap-3">
      <button type="button" aria-pressed={!erasing} onClick={() => setErasing(false)} className={`min-h-11 rounded-md px-3 text-sm font-bold ${!erasing ? "bg-[var(--teal)] text-white" : "bg-white"}`}>Paint</button>
      <button type="button" aria-pressed={erasing} onClick={() => setErasing(true)} className={`min-h-11 rounded-md px-3 text-sm font-bold ${erasing ? "bg-[var(--teal)] text-white" : "bg-white"}`}>Erase</button>
      <label className="text-xs font-bold">Brush size<input aria-label="Brush size" type="range" min="5" max="120" value={brushSize} onChange={(event) => setBrushSize(Number(event.target.value))} className="ml-2 align-middle" /></label>
      <label className="text-xs font-bold">Zoom<select value={zoom} onChange={(event) => setZoom(Number(event.target.value))} className="ml-2 min-h-11 bg-white px-2">{[100, 150, 200, 300].map((value) => <option key={value} value={value}>{value}%</option>)}</select></label>
      <button type="button" disabled={!undoCount || saving} onClick={() => { const previous = history.current.pop(); if (previous) { mask.current?.getContext("2d")?.putImageData(previous, 0, 0); repaint(); } setUndoCount(history.current.length); }} className="min-h-11 px-3 text-sm font-bold disabled:opacity-50">Undo</button>
      <button type="button" disabled={!ready || saving} onClick={() => { checkpoint(); const context = mask.current?.getContext("2d"); if (context && mask.current) { context.fillStyle = "black"; context.fillRect(0, 0, mask.current.width, mask.current.height); repaint(); } }} className="min-h-11 px-3 text-sm font-bold disabled:opacity-50">Clear</button>
    </div>
    {!ready && !error && <p role="status">Loading image...</p>}
    <div className="max-h-[55vh] overflow-auto border border-[var(--line)] bg-[#252a27]"><canvas ref={canvas} aria-label="Face mask drawing canvas" style={{ width: `${zoom}%`, maxWidth: "none", touchAction: "none", cursor: "crosshair", display: ready ? "block" : "none" }} onPointerDown={(event) => paint(event, true)} onPointerMove={(event) => paint(event, false)} onPointerUp={() => { lastPoint.current = null; }} onPointerCancel={() => { lastPoint.current = null; }} /></div>
    {error && <p role="alert" className="mt-3 text-sm font-bold text-[var(--accent)]">{error}</p>}
    <div className="mt-4 flex flex-wrap justify-end gap-3"><button type="button" disabled={saving} onClick={onRemove} className="min-h-11 px-4 text-sm font-bold">Remove mask</button><button type="button" disabled={!ready || saving} onClick={() => { void save(); }} className="min-h-11 rounded-md bg-[var(--accent)] px-5 text-sm font-bold text-white disabled:opacity-50">{saving ? "Saving..." : "Save mask"}</button></div>
  </dialog>;
}
