import { NextResponse } from "next/server";
import { z } from "zod";
import { listLocations, removeLocation, updateLocation } from "@/lib/locations/storage";
import { linkedLorasSchema, locationDescriptionSchema, locationKindSchema, locationNameSchema, locationSummaries, viewpointInputsSchema } from "@/lib/runtime/app-preferences";

export const runtime = "nodejs";

const updateSchema = z.object({ name: locationNameSchema.optional(), kind: locationKindSchema.optional(), description: locationDescriptionSchema.optional(), loras: linkedLorasSchema.optional(), viewpoints: viewpointInputsSchema.optional() });

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? fallback;
  return error instanceof Error ? error.message : fallback;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await updateLocation(id, updateSchema.parse(await request.json()));
    return NextResponse.json({ locations: locationSummaries(await listLocations()) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Location could not be saved.") }, { status: 400 });
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return NextResponse.json({ locations: locationSummaries(await removeLocation(id)) });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Location could not be removed.") }, { status: 400 });
  }
}
