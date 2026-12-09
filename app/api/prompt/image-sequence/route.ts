import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { draftImageSequence, ImageSequenceDraftError, imageSequenceDraftRequestSchema } from "@/lib/prompt-enhancer/image-sequence";
import { checkRateLimit, PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS, promptRateKey } from "@/lib/security/rate-limit";
import { GpuBusyError } from "@/lib/services/job-runner";

export const runtime = "nodejs";

export async function POST(request: Request) {
  // Drafting shares the enhancer's budget: both occupy the same language model and GPU.
  const rate = checkRateLimit(promptRateKey(request), PROMPT_RATE_LIMIT, PROMPT_RATE_WINDOW_MS);
  if (!rate.allowed) return NextResponse.json({ error: "Too many prompt requests. Wait a moment, then draft again." }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSeconds) } });
  try {
    const input = imageSequenceDraftRequestSchema.parse(await request.json());
    return NextResponse.json(await draftImageSequence(input), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? "The request was not valid." }, { status: 400 });
    if (error instanceof ImageSequenceDraftError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof GpuBusyError) return NextResponse.json({ error: error.message }, { status: 409, headers: { "Retry-After": "10" } });
    return NextResponse.json({ error: error instanceof Error ? error.message : "The sequence could not be drafted." }, { status: 500 });
  }
}
