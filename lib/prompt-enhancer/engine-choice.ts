import { config } from "@/lib/config";
import { getAppPreferences, getAppPreferencesSync, type AppPreferences } from "@/lib/runtime/app-preferences";
import type { PromptEnhancerEngine } from "./engines";

function choose({ promptEnhancerEngine }: AppPreferences): { engine: PromptEnhancerEngine; source: "settings" | "environment" } {
  return promptEnhancerEngine ? { engine: promptEnhancerEngine, source: "settings" } : { engine: config.PROMPT_ENHANCER_ENGINE, source: "environment" };
}

/** The engine that rewrites prompts. Settings win over `PROMPT_ENHANCER_ENGINE`, which only applies until a choice is saved. */
export async function getPromptEnhancerEngine() {
  return choose(await getAppPreferences());
}

/** The same choice, read without yielding. */
export function getPromptEnhancerEngineSync() {
  return choose(getAppPreferencesSync());
}
