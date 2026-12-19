"use client";

import { useEffect, useState } from "react";
import { describeEngineActivity, type PromptEngineActivity } from "@/lib/prompt-enhancer/engines";

/** Quick rewrites need no status line, so the first look waits this long. */
const FIRST_POLL_MS = 1000;
const POLL_MS = 1000;

/**
 * What the prompt engine is doing while `active`: loading, reading the prompt,
 * or writing at so many tokens a second. Only WanGP's engine reports this; it
 * runs out of sight, unlike LM Studio's window.
 *
 * Each poll is scheduled after the last one answers, so a slow server cannot
 * pile requests up.
 */
export function usePromptEngineActivity(active: boolean) {
  const [line, setLine] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch("/api/prompt/engine", { cache: "no-store" });
        if (response.ok && !cancelled) setLine(describeEngineActivity((await response.json()) as PromptEngineActivity));
      } catch {
        // A missed reading only costs the status line.
      }
      if (!cancelled) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, FIRST_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      setLine(undefined);
    };
  }, [active]);
  return active ? line : undefined;
}
