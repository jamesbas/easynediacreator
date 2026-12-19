import { NextResponse } from "next/server";
import { z } from "zod";
import { getPromptEnhancerEngine } from "@/lib/prompt-enhancer/engine-choice";
import { getPromptEngineStatus } from "@/lib/prompt-enhancer/engine-status";
import { PROMPT_ENHANCER_ENGINES, WANGP_LLM_ENGINES } from "@/lib/prompt-enhancer/engines";
import { setAppPreferences } from "@/lib/runtime/app-preferences";
import { isGpuBusy } from "@/lib/services/job-runner";
import { getWangpEngineChoice, getWangpLlmHealth, stopWangpLlm, wangpModelId } from "@/lib/services/wangp-llm";
import { logger } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

const wangpEngineIds = WANGP_LLM_ENGINES.map((engine) => engine.id) as [string, ...string[]];
const selectionSchema = z.object({
  engine: z.enum(PROMPT_ENHANCER_ENGINES).optional(),
  wangpEngine: z.enum(wangpEngineIds, { message: "Choose one of WanGP's local engines." }).optional(),
});

export async function GET() {
  return NextResponse.json(await getPromptEngineStatus(), { headers: { "Cache-Control": "no-store" } });
}

/**
 * Saves the engine choices. A loaded WanGP engine that is no longer wanted —
 * because LM Studio was chosen, or another WanGP model — is ended here, so it
 * does not sit on the GPU until its idle timeout.
 */
export async function POST(request: Request) {
  let selection;
  try {
    selection = selectionSchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json({ error: error instanceof z.ZodError ? error.issues[0]?.message : "The request was not valid." }, { status: 400 });
  }
  await setAppPreferences({ ...(selection.engine ? { promptEnhancerEngine: selection.engine } : {}), ...(selection.wangpEngine ? { wangpLlmEngine: selection.wangpEngine } : {}) });

  let warning: string | undefined;
  const [health, { engine }, { engine: wanted }] = await Promise.all([getWangpLlmHealth(), getPromptEnhancerEngine(), getWangpEngineChoice()]);
  const unwanted = health.reachable && (engine !== "wangp" || (wanted !== "wangp" && health.model !== wangpModelId(wanted)));
  // A rewrite in flight keeps its engine; the next render or the idle timeout ends it instead.
  if (unwanted && !isGpuBusy()) {
    try {
      await stopWangpLlm();
    } catch (error) {
      warning = error instanceof Error ? error.message : String(error);
      logger.warn({ event: "llm.wangp.stop_failed", message: warning }, "Could not stop WanGP's engine after the prompt engine changed");
    }
  }
  return NextResponse.json({ ...(await getPromptEngineStatus()), ...(warning ? { warning } : {}) }, { headers: { "Cache-Control": "no-store" } });
}
