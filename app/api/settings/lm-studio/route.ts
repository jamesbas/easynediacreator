import { NextResponse } from "next/server";
import { z } from "zod";
import { forgetResolvedModel, getPinnedModel, listModels } from "@/lib/prompt-enhancer/lm-studio";
import { lmStudioModelSchema, setAppPreferences } from "@/lib/runtime/app-preferences";

export const dynamic = "force-dynamic";

const selectionSchema = z.object({ model: lmStudioModelSchema });

export async function GET() {
  const [catalog, pinned] = await Promise.all([listModels(), getPinnedModel()]);
  if (!catalog.ok) return NextResponse.json({ error: catalog.detail, pinned }, { status: 503 });
  return NextResponse.json({ models: catalog.models, pinned });
}

/** An empty id hands the choice back to whatever LM Studio has loaded. */
export async function POST(request: Request) {
  try {
    const { model } = selectionSchema.parse(await request.json());
    if (model) {
      const catalog = await listModels();
      if (!catalog.ok) return NextResponse.json({ error: catalog.detail }, { status: 503 });
      if (!catalog.models.some((candidate) => candidate.id === model)) return NextResponse.json({ error: `LM Studio does not offer a model called '${model}'.` }, { status: 400 });
    }
    await setAppPreferences({ lmStudioModel: model });
    forgetResolvedModel();
    return NextResponse.json({ pinned: await getPinnedModel() });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The LM Studio model could not be saved." }, { status: 400 });
  }
}
