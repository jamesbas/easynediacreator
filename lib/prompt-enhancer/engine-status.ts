import { config } from "@/lib/config";
import { getWangpEngineChoice, getWangpLlmHealth, wangpLlmLogPath, wangpLlmSetupProblem, wangpQuantization } from "@/lib/services/wangp-llm";
import { getPromptEnhancerEngine } from "./engine-choice";

/** Everything the Settings page shows about the prompt engines. */
export async function getPromptEngineStatus() {
  const [engine, wangpEngine, health] = await Promise.all([getPromptEnhancerEngine(), getWangpEngineChoice(), getWangpLlmHealth()]);
  return {
    engine,
    wangp: {
      engine: wangpEngine,
      quantization: wangpQuantization(wangpEngine.engine) || "WanGP's setting",
      health,
      setupProblem: wangpLlmSetupProblem(),
      logPath: wangpLlmLogPath(),
      idleExitSeconds: config.WANGP_LLM_IDLE_EXIT_SECONDS,
    },
  };
}

export type PromptEngineStatus = Awaited<ReturnType<typeof getPromptEngineStatus>>;
