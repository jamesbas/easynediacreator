import { NextResponse } from "next/server";
import { z } from "zod";
import { getPromptEngineStatus } from "@/lib/prompt-enhancer/engine-status";
import { ensureWangpEngine } from "@/lib/prompt-enhancer/wangp-llm";
import { isGpuBusy, trackPromptEnhancement } from "@/lib/services/job-runner";
import { stopWangpLlm, wangpLlmSetupProblem } from "@/lib/services/wangp-llm";
import { logger } from "@/lib/telemetry";

export const dynamic = "force-dynamic";

const actionSchema = z.object({ action: z.enum(["load", "unload"]) });

/**
 * Load or unload WanGP's engine by hand. A load can take minutes on a cold
 * disk, so it starts in the background and the page polls the status.
 */
export async function POST(request: Request) {
  let action;
  try {
    ({ action } = actionSchema.parse(await request.json()));
  } catch {
    return NextResponse.json({ error: "Send an action of load or unload." }, { status: 400 });
  }
  if (isGpuBusy()) return NextResponse.json({ error: "The GPU is busy with a render, a mask suggestion or a prompt request. Wait for it to finish, then try again." }, { status: 409, headers: { "Retry-After": "10" } });

  if (action === "load") {
    const problem = wangpLlmSetupProblem();
    if (problem) return NextResponse.json({ error: problem }, { status: 501 });
    // Holds the GPU like a rewrite on this engine would, so no render starts underneath the load.
    void trackPromptEnhancement(() => ensureWangpEngine(), { holdGpu: true }).catch((error) => logger.warn({ event: "llm.wangp.load_failed", message: error instanceof Error ? error.message : String(error) }, "WanGP's engine did not load"));
    return NextResponse.json(await getPromptEngineStatus(), { status: 202, headers: { "Cache-Control": "no-store" } });
  }
  try {
    await stopWangpLlm();
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "WanGP's engine could not be stopped." }, { status: 500 });
  }
  return NextResponse.json(await getPromptEngineStatus(), { headers: { "Cache-Control": "no-store" } });
}
