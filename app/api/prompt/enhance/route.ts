import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { enhancePrompt, enhancePromptRequestSchema, PromptEnhancementError } from "@/lib/prompt-enhancer/enhance";
import { getPromptEnhancerEngine } from "@/lib/prompt-enhancer/engine-choice";
import { checkRateLimit, PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS, promptRateKey } from "@/lib/security/rate-limit";
import { GpuBusyError, trackPromptEnhancement } from "@/lib/services/job-runner";
import { isRuntimeControlEnabled } from "@/lib/services/llm-runtime";

export const runtime = "nodejs";

export async function POST(request: Request) {
  // A rewrite occupies the same GPU the renders want, so it is metered like one.
  const rate = checkRateLimit(promptRateKey(request), PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS);
  if (!rate.allowed) return NextResponse.json({ error: "Too many enhancement requests." }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } });
  try {
    const input = enhancePromptRequestSchema.parse(await request.json());
    // WanGP's engine is stopped before every render, so a rewrite on it has to hold the GPU until it answers.
    const holdGpu = (await getPromptEnhancerEngine()).engine === "wangp" && await isRuntimeControlEnabled();
    return NextResponse.json(await trackPromptEnhancement(() => enhancePrompt(input), { holdGpu }), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? "The request was not valid." }, { status: 400 });
    if (error instanceof PromptEnhancementError) return NextResponse.json({ error: error.message }, { status: error.reason === "not_configured" ? 501 : 502 });
    if (error instanceof GpuBusyError) return NextResponse.json({ error: error.message }, { status: 409, headers: { "Retry-After": "10" } });
    return NextResponse.json({ error: error instanceof Error ? error.message : "The prompt could not be enhanced." }, { status: 500 });
  }
}
