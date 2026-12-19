"use client";

import { Power, PowerOff } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ENGINE_LABELS, PROMPT_ENHANCER_ENGINES, WANGP_LLM_ENGINES, type PromptEnhancerEngine } from "@/lib/prompt-enhancer/engines";
import type { PromptEngineStatus } from "@/lib/prompt-enhancer/engine-status";

const ENGINE_DESCRIPTIONS: Record<PromptEnhancerEngine, string> = {
  "lm-studio": "An OpenAI-compatible server at LM_STUDIO_BASE_URL. Choose its model below.",
  wangp: "WanGP's built-in language models, the ones behind Deepy and its prompt enhancer. EasyMediaGen starts them from WanGP's own install when a prompt needs rewriting and ends them before every render. No second copy of the weights, and usually several times faster than LM Studio on one GPU.",
};

function describeHealth(health: PromptEngineStatus["wangp"]["health"]) {
  switch (health.state) {
    case "ready": return { text: `Loaded: ${health.model}${health.last?.tokensPerSecond ? ` · last answer ${Math.round(health.last.tokensPerSecond)} tok/s` : ""}`, tone: "good" as const };
    case "starting":
    case "loading": return { text: "Loading... a cold first load reads 10-20 GB and can take a few minutes.", tone: undefined };
    case "failed": return { text: `Failed to load: ${health.error}`, tone: "bad" as const };
    default: return { text: "Not loaded. It loads on the first rewrite, or now with Load.", tone: undefined };
  }
}

export function PromptEngineControl({ initialStatus }: { initialStatus: PromptEngineStatus }) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState<"saving" | "load" | "unload" | undefined>();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const { engine, wangp } = status;
  const loading = wangp.health.state === "starting" || wangp.health.state === "loading";
  const health = describeHealth(wangp.health);
  const listed = WANGP_LLM_ENGINES.some((candidate) => candidate.id === wangp.engine.engine);

  // A load runs in the background, so its progress is read back until it settles.
  useEffect(() => {
    if (!loading) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/settings/prompt-engine", { cache: "no-store" });
        if (response.ok && !cancelled) setStatus(await response.json());
      } catch {
        // The next render of this effect tries again.
      }
    }, 2000);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [loading, status]);

  const save = async (selection: { engine?: PromptEnhancerEngine; wangpEngine?: string }) => {
    setBusy("saving"); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/settings/prompt-engine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(selection) });
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? "The prompt engine could not be saved."); return; }
      setStatus(result);
      if (result.warning) setError(result.warning); else setSaved(true);
      router.refresh();
    } catch {
      setError("The prompt engine could not be saved.");
    } finally {
      setBusy(undefined);
    }
  };

  const act = async (action: "load" | "unload") => {
    setBusy(action); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/settings/prompt-engine/wangp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const result = await response.json();
      if (!response.ok) { setError(result.error ?? `WanGP's engine could not ${action}.`); return; }
      setStatus(result);
    } catch {
      setError(`WanGP's engine could not ${action}.`);
    } finally {
      setBusy(undefined);
    }
  };

  return <div className="max-w-2xl space-y-4">
    <fieldset disabled={Boolean(busy)} className="space-y-2">
      <legend className="text-xs font-bold text-[var(--muted)]">Engine</legend>
      {PROMPT_ENHANCER_ENGINES.map((candidate) => <label key={candidate} className="flex cursor-pointer items-start gap-3 rounded-md border border-[var(--line)] bg-white p-3 text-sm has-[:checked]:border-[var(--teal)]">
        <input type="radio" name="prompt-engine" value={candidate} checked={engine.engine === candidate} onChange={() => save({ engine: candidate })} className="mt-1" />
        <span><span className="font-bold">{ENGINE_LABELS[candidate]}</span><span className="mt-1 block text-xs leading-5 text-[var(--muted)]">{ENGINE_DESCRIPTIONS[candidate]}</span></span>
      </label>)}
      {engine.source === "environment" && <p className="text-xs text-[var(--muted)]">Currently set by PROMPT_ENHANCER_ENGINE (default LM Studio). Choosing here overrides it.</p>}
    </fieldset>

    {engine.engine === "wangp" && <div className="space-y-3 rounded-md border border-[var(--line)] bg-[#f6f5f0] p-4">
      {wangp.setupProblem && <p role="alert" className="text-sm font-semibold text-[var(--accent)]">{wangp.setupProblem}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-1 text-xs font-bold text-[var(--muted)]">WanGP model
          <select value={wangp.engine.engine} disabled={Boolean(busy)} onChange={(event) => save({ wangpEngine: event.target.value })} className="mt-2 min-h-11 w-full rounded-md border border-[#b8beb7] bg-white px-3 text-sm font-normal text-[var(--foreground)] disabled:opacity-60">
            {!listed && <option value={wangp.engine.engine}>{wangp.engine.engine} (from WANGP_LLM_ENGINE)</option>}
            {WANGP_LLM_ENGINES.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
          </select>
        </label>
        <button type="button" disabled={Boolean(busy) || loading || wangp.health.state === "ready" || Boolean(wangp.setupProblem)} onClick={() => act("load")} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-sm font-bold disabled:opacity-60"><Power aria-hidden="true" size={15} />{busy === "load" ? "Starting..." : "Load"}</button>
        <button type="button" disabled={Boolean(busy) || !wangp.health.reachable} onClick={() => act("unload")} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-[var(--line)] bg-white px-3 text-sm font-bold disabled:opacity-60"><PowerOff aria-hidden="true" size={15} />{busy === "unload" ? "Unloading..." : "Unload"}</button>
      </div>
      <p role="status" className={`text-sm ${health.tone === "good" ? "text-[var(--teal)]" : health.tone === "bad" ? "font-semibold text-[var(--accent)]" : "text-[var(--muted)]"}`}>{health.text}</p>
      <p className="text-xs leading-5 text-[var(--muted)]">
        Quantization: {wangp.quantization}. Download the model once in WanGP (Configuration → Deepy / Prompt Enhancer); otherwise the first load downloads it, which is large. It is unloaded before every render{wangp.idleExitSeconds ? ` and after ${Math.max(1, Math.round(wangp.idleExitSeconds / 60))} idle minutes` : ""}. Log: <span className="font-mono">{wangp.logPath}</span>
      </p>
      {wangp.engine.source === "environment" && listed && <p className="text-xs text-[var(--muted)]">Currently set by WANGP_LLM_ENGINE. Choosing here overrides it.</p>}
    </div>}
    {busy === "saving" && <p className="text-xs text-[var(--muted)]">Saving selection...</p>}
    {saved && <p className="text-xs text-[var(--teal)]">Saved.</p>}
    {error && <p role="alert" className="text-xs font-semibold text-[var(--accent)]">{error}</p>}
  </div>;
}
