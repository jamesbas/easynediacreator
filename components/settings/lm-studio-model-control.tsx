"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { LmStudioModel, PinnedModel } from "@/lib/prompt-enhancer/lm-studio";

function describe(model: LmStudioModel) {
  const details = [model.type === "vlm" ? "vision" : model.type === "llm" ? "text only" : undefined, model.quantization, model.state === "loaded" ? "loaded" : undefined].filter(Boolean);
  return details.length ? `${model.id} (${details.join(", ")})` : model.id;
}

export function LmStudioModelControl({ initialModels, initialPinned, initialError }: { initialModels: LmStudioModel[]; initialPinned: PinnedModel; initialError?: string }) {
  const router = useRouter();
  const [models, setModels] = useState(initialModels);
  const [pinned, setPinned] = useState(initialPinned);
  const [busy, setBusy] = useState<"saving" | "refreshing" | undefined>();
  const [error, setError] = useState(initialError ?? "");
  const [saved, setSaved] = useState(false);
  // A pinned model that LM Studio no longer lists is kept visible rather than silently swapped.
  const missing = pinned.id && !models.some((model) => model.id === pinned.id);

  const refresh = async () => {
    setBusy("refreshing"); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/settings/lm-studio", { cache: "no-store" });
      const result = await response.json();
      if (result.pinned) setPinned(result.pinned);
      if (!response.ok) { setError(result.error ?? "LM Studio models could not be listed."); return; }
      setModels(result.models);
    } catch {
      setError("LM Studio models could not be listed.");
    } finally {
      setBusy(undefined);
    }
  };

  const select = async (next: string) => {
    const previous = pinned;
    setPinned({ id: next, source: next ? "settings" : "automatic" }); setBusy("saving"); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/settings/lm-studio", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: next }) });
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? "The LM Studio model could not be saved."); setPinned(previous); return; }
      setPinned(result.pinned);
      setSaved(true);
      router.refresh();
    } catch {
      setError("The LM Studio model could not be saved."); setPinned(previous);
    } finally {
      setBusy(undefined);
    }
  };

  return <div className="max-w-2xl">
    <div className="flex flex-wrap items-end gap-2">
      <label className="block min-w-0 flex-1 text-xs font-bold text-[var(--muted)]">LM Studio model
        <select value={pinned.id} disabled={Boolean(busy)} onChange={(event) => select(event.target.value)} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 text-sm font-normal text-[var(--foreground)] disabled:opacity-60">
          <option value="">Automatic: use whichever model LM Studio has loaded</option>
          {missing && <option value={pinned.id}>{pinned.id} (not listed by LM Studio)</option>}
          {models.map((model) => <option key={model.id} value={model.id}>{describe(model)}</option>)}
        </select>
      </label>
      <button type="button" disabled={Boolean(busy)} onClick={refresh} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-[var(--line)] px-3 text-sm font-bold hover:bg-white disabled:opacity-60"><RefreshCw aria-hidden="true" size={15} className={busy === "refreshing" ? "animate-spin" : ""} />Refresh list</button>
    </div>
    <p className="mt-2 text-xs leading-5 text-[var(--muted)]">
      {pinned.source === "environment" ? "Currently set by LM_STUDIO_MODEL in .env.local. Choosing a model here overrides it." : "A model that is not loaded yet is loaded by LM Studio on first use (just-in-time loading, on by default)."}
    </p>
    {busy === "saving" && <p className="mt-2 text-xs text-[var(--muted)]">Saving selection...</p>}
    {saved && <p className="mt-2 text-xs text-[var(--teal)]">Saved.</p>}
    {error && <p role="alert" className="mt-2 text-xs font-semibold text-[var(--accent)]">{error}</p>}
  </div>;
}
