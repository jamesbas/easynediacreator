import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { storeSourceMask } from "@/lib/services/image-mask-service";
import { publicUpload } from "@/lib/uploads/storage";
import { logger } from "@/lib/telemetry";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("mask");
    if (!(file instanceof File)) throw new Error("Choose a mask to upload.");
    if (file.size > config.MAX_IMAGE_UPLOAD_MB * 1024 * 1024) throw new Error(`Mask must be smaller than ${config.MAX_IMAGE_UPLOAD_MB} MB.`);
    const upload = await storeSourceMask(Buffer.from(await file.arrayBuffer()), {
      sourceUploadId: typeof form.get("sourceUploadId") === "string" ? String(form.get("sourceUploadId")) : undefined,
      sourceAssetId: typeof form.get("sourceAssetId") === "string" ? String(form.get("sourceAssetId")) : undefined,
    });
    logger.info({ event: "mask.accepted", uploadId: upload.id }, "Source mask saved");
    return NextResponse.json({ upload: publicUpload(upload) }, { status: 201 });
  } catch (error) {
    logger.warn({ event: "mask.rejected", error }, "Source mask rejected");
    return NextResponse.json({ error: error instanceof Error ? error.message : "Mask upload failed." }, { status: 400 });
  }
}
