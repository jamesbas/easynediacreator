import { NextResponse } from "next/server";
import { removeLocationReference } from "@/lib/locations/storage";
import { locationSummaries } from "@/lib/runtime/app-preferences";

export const runtime = "nodejs";

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    return NextResponse.json({ locations: locationSummaries(await removeLocationReference(id)) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Location reference image could not be removed." }, { status: 400 });
  }
}
