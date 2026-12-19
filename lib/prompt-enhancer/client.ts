import { getWangpLlmHealth, wangpLlmSetupProblem } from "@/lib/services/wangp-llm";
import type { CompleteJsonOptions, CompletionResult } from "./completion";
import { getPromptEnhancerEngine } from "./engine-choice";
import type { PromptEngineActivity } from "./engines";
import { completeJson as completeWithLmStudio, isLmStudioConfigured } from "./lm-studio";
import { completeJsonWithWangp } from "./wangp-llm";

/** The prompt rewrites and sequence drafts, sent to whichever engine Settings selects. */

/**
 * Whether the selected engine can be asked at all. LM Studio needs a base URL;
 * WanGP's engine needs WanGP's install and the server script on this machine.
 */
export async function isPromptEnhancerConfigured() {
  const { engine } = await getPromptEnhancerEngine();
  return engine === "wangp" ? !wangpLlmSetupProblem() : isLmStudioConfigured();
}

export async function completeJson<T>(options: CompleteJsonOptions<T>): Promise<CompletionResult<T>> {
  const { engine } = await getPromptEnhancerEngine();
  return engine === "wangp" ? completeJsonWithWangp(options) : completeWithLmStudio(options);
}

/**
 * What the engine is doing right now, for the status line beside a running
 * rewrite. Only WanGP's engine reports it: LM Studio shows its speed in its own
 * window and answers whole.
 */
export async function getPromptEngineActivity(): Promise<PromptEngineActivity> {
  const { engine } = await getPromptEnhancerEngine();
  if (engine !== "wangp") return { engine, activity: null, last: null };
  const health = await getWangpLlmHealth(1500);
  return { engine, state: health.state, activity: health.activity, last: health.last };
}
