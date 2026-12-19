import { NextResponse } from "next/server";
import { getPromptEngineActivity } from "@/lib/prompt-enhancer/client";

export const dynamic = "force-dynamic";

/** Polled once a second while a rewrite or draft runs, for the status line beside it. */
export async function GET() {
  return NextResponse.json(await getPromptEngineActivity(), { headers: { "Cache-Control": "no-store" } });
}
