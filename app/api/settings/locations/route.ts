import { NextResponse } from "next/server";
import { z } from "zod";
import { createLocation, listLocations } from "@/lib/locations/storage";
import { locationDescriptionSchema, locationKindSchema, locationNameSchema, locationSummaries } from "@/lib/runtime/app-preferences";

export const runtime = "nodejs";

const createSchema = z.object({ name: locationNameSchema, kind: locationKindSchema.optional(), description: locationDescriptionSchema.optional() });

export async function GET() {
  return NextResponse.json({ locations: locationSummaries(await listLocations()) });
}

export async function POST(request: Request) {
  try {
    await createLocation(createSchema.parse(await request.json()));
    return NextResponse.json({ locations: locationSummaries(await listLocations()) }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error, "Location could not be created.") }, { status: 400 });
  }
}

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? fallback;
  return error instanceof Error ? error.message : fallback;
}
