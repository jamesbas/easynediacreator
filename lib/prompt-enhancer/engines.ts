/**
 * The language models that can rewrite prompts. Kept free of server imports so
 * the Settings controls can share the lists.
 */
export const PROMPT_ENHANCER_ENGINES = ["lm-studio", "wangp"] as const;
export type PromptEnhancerEngine = (typeof PROMPT_ENHANCER_ENGINES)[number];

export const ENGINE_LABELS: Record<PromptEnhancerEngine, string> = { "lm-studio": "LM Studio", wangp: "WanGP's engine" };

/** A WanGP engine name is passed to a spawned process, so it may not look like a flag. */
export const WANGP_ENGINE_NAME = /^[A-Za-z0-9_]+$/;

/**
 * WanGP's local engines (`shared.remote_llm.config.LOCAL_ENGINE_TO_ENHANCER_ID`).
 * `wangp` follows whichever engine WanGP's own Prompt Enhancer settings select.
 */
export const WANGP_LLM_ENGINES = [
  { id: "qwen4_35b_a3b", label: "Qwen4 35B-A3B (fastest, fits 8 GB+)" },
  { id: "qwen38_27b", label: "Qwen3.8 27B" },
  { id: "qwen38_9b", label: "Qwen3.8 9B" },
  { id: "qwen38_flash_next", label: "Qwen3.8 Flash-Next" },
  { id: "inkling2_mini", label: "Inkling 2 Mini" },
  { id: "wangp", label: "As set in WanGP's Prompt Enhancer settings" },
] as const;

export type WangpLlmState = "stopped" | "starting" | "loading" | "ready" | "failed";

/** The completion in progress, for a live tokens-per-second display. */
export type LlmActivity = {
  /** Reading the prompt, which the engine does in one step before the first token, or writing the answer. */
  phase: "reading" | "writing";
  promptTokens: number;
  completionTokens: number;
  tokensPerSecond: number;
  seconds: number;
  /** The first call after loading, which first spends a few seconds preparing the engine. */
  warmingUp: boolean;
};

export type LlmCallTotals = { promptTokens: number; completionTokens: number; tokensPerSecond: number; seconds: number };

/** What the prompt engine is doing, for the status line beside a running rewrite. */
export type PromptEngineActivity = {
  engine: PromptEnhancerEngine;
  state?: WangpLlmState;
  activity: LlmActivity | null;
  last: LlmCallTotals | null;
};

/** One line for the UI; `undefined` when there is nothing worth saying. */
export function describeEngineActivity(status: PromptEngineActivity | undefined) {
  if (!status || status.engine !== "wangp") return undefined;
  if (status.state === "starting" || status.state === "loading") return "Loading WanGP's engine...";
  const activity = status.activity;
  if (!activity) return undefined;
  if (activity.warmingUp && activity.phase === "reading") return "Warming up the engine...";
  if (activity.phase === "reading") return activity.promptTokens ? `Reading ${activity.promptTokens.toLocaleString()}-token prompt...` : "Reading the prompt...";
  return `${Math.round(activity.tokensPerSecond)} tok/s · ${activity.completionTokens.toLocaleString()} tokens`;
}
