import { NextResponse } from "next/server";
import { z } from "zod";
import { getModels } from "@/lib/runtime/model-cache";
import { getFaceSwapKind } from "@/lib/face-swap-preset";
import { inpaintingMode } from "@/lib/wan-gp/image-mask";
import { getWanGpClient } from "@/lib/wan-gp";
import { maskSourceSchema, resolveMaskSource, storeSourceMask } from "@/lib/services/image-mask-service";
import { runMaskGpuTask } from "@/lib/services/job-runner";
import { publicUpload } from "@/lib/uploads/storage";
import { logger } from "@/lib/telemetry";

export const runtime = "nodejs";
const suggestionSchema = maskSourceSchema.safeExtend({
  modelKey: z.string().min(1),
  description: z.string().trim().min(1, "Describe the face to mask.").max(500),
});

export async function GET() {
  try { return NextResponse.json(await getWanGpClient().getMaskSupport()); }
  catch (error) {
    logger.warn({ event: "mask.discovery_failed", error }, "Magic Mask discovery failed");
    return NextResponse.json({ error: error instanceof Error ? error.message : "Mask discovery failed." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const selection = suggestionSchema.parse(await request.json());
    const model = (await getModels()).find((candidate) => candidate.key === selection.modelKey && candidate.workflowType === "image-edit");
    if (!model || model.availability !== "available" || !getFaceSwapKind(model) || !inpaintingMode(model.schema)) throw new Error("Choose an available Qwen 2511 or Krea Identity Edit v2 model that supports masks.");
    const source = resolveMaskSource(selection);
    const client = getWanGpClient();
    const support = await client.getMaskSupport();
    if (!support.supported) throw new Error(support.reason);
    const keywords = selection.description.split(/[,;\n]+/).map((keyword) => keyword.trim()).filter(Boolean);
    if (!keywords.length) throw new Error("Describe the face to mask.");
    const upload = await runMaskGpuTask(async () => storeSourceMask(await client.createImageMask(source.path, keywords), selection));
    logger.info({ event: "mask.suggested", uploadId: upload.id, fake: support.fake }, "Mask suggestion created for review");
    return NextResponse.json({ upload: publicUpload(upload), fake: support.fake }, { status: 201 });
  } catch (error) {
    logger.warn({ event: "mask.suggestion_failed", error }, "Mask suggestion failed");
    return NextResponse.json({ error: error instanceof z.ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : "Mask suggestion failed." }, { status: error instanceof z.ZodError ? 400 : 409 });
  }
}
