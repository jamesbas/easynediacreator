import { NextResponse } from "next/server";
import { config } from "@/lib/config";
import { addLocationReference, listLocations } from "@/lib/locations/storage";
import { locationSummaries } from "@/lib/runtime/app-preferences";
import { logger } from "@/lib/telemetry";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("image");
    const locationId = form.get("locationId");
    const viewpointId = form.get("viewpointId");
    if (typeof locationId !== "string" || !locationId) return NextResponse.json({ error: "Choose which location the image belongs to." }, { status: 400 });
    if (!(file instanceof File)) return NextResponse.json({ error: "Choose an image to upload." }, { status: 400 });
    if (file.size > config.MAX_IMAGE_UPLOAD_MB * 1024 * 1024) return NextResponse.json({ error: `Image must be smaller than ${config.MAX_IMAGE_UPLOAD_MB} MB.` }, { status: 413 });
    const reference = await addLocationReference(locationId, Buffer.from(await file.arrayBuffer()), typeof viewpointId === "string" && viewpointId ? viewpointId : undefined);
    logger.info({ event: "location-reference.added", locationId, referenceId: reference.id }, "Location reference image saved");
    return NextResponse.json({ locations: locationSummaries(await listLocations()) }, { status: 201 });
  } catch (error) {
    logger.warn({ event: "location-reference.rejected", error }, "Location reference image rejected");
    return NextResponse.json({ error: error instanceof Error ? error.message : "Location reference image could not be saved." }, { status: 400 });
  }
}
