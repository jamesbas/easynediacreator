import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { SequenceValidationError } from "@/lib/image-sequence";
import { createImageSequence, imageSequenceApprovalSchema, SequenceConflictError } from "@/lib/services/image-sequence-service";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const input = imageSequenceApprovalSchema.parse(await request.json());
    const { batchId, jobIds } = await createImageSequence(input);
    return NextResponse.json({ batchId, jobIds }, { status: 202 });
  } catch (error) {
    if (error instanceof ZodError) return NextResponse.json({ error: error.issues[0]?.message ?? "The sequence was not valid." }, { status: 400 });
    if (error instanceof SequenceValidationError) return NextResponse.json({ error: error.message, issues: error.issues }, { status: 400 });
    if (error instanceof SequenceConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
    return NextResponse.json({ error: error instanceof Error ? error.message : "The sequence could not be queued." }, { status: 409 });
  }
}
