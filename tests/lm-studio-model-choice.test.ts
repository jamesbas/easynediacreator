import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * Which LM Studio model a rewrite goes to.
 *
 * The choice made in Settings must beat `LM_STUDIO_MODEL`, and "Automatic" must
 * beat it too — otherwise a stale `.env.local` entry silently overrides the
 * dropdown. `lib/config.ts` reads the environment once at module load, so the
 * modules are imported fresh after the environment is set.
 */
async function load(envModel = "") {
  vi.resetModules();
  vi.stubEnv("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1");
  vi.stubEnv("LM_STUDIO_MODEL", envModel);
  const client = await import("@/lib/prompt-enhancer/lm-studio");
  const preferences = await import("@/lib/runtime/app-preferences");
  client.resetResponseFormatNegotiation();
  return { ...client, ...preferences };
}

const catalog = [
  { id: "loaded-model", state: "loaded", type: "llm" },
  { id: "chosen-model", state: "not-loaded", type: "vlm" },
  { id: "env-model", state: "not-loaded", type: "llm" },
  { id: "text-embedding-nomic", state: "not-loaded", type: "embeddings" },
];

/** Serves the catalogue and records which model each chat call named. */
function lmStudio() {
  const sentTo: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/v0/models")) return Response.json({ data: catalog });
    sentTo.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Response.json({ choices: [{ message: { content: '{"prompt":"rewritten"}' } }] });
  }));
  return sentTo;
}

const options = { system: "s", user: "u", schema: z.object({ prompt: z.string() }), schemaName: "t", jsonSchema: {} };

afterEach(async () => {
  const { setAppPreferences } = await import("@/lib/runtime/app-preferences");
  await setAppPreferences({ lmStudioModel: undefined });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("choosing the LM Studio model", () => {
  it("lists chat models but not embedding models", async () => {
    const { listModels } = await load();
    lmStudio();

    const result = await listModels();

    expect(result.ok && result.models.map((model) => model.id)).toEqual(["chosen-model", "env-model", "loaded-model"]);
  });

  it("sends to the model saved in Settings over LM_STUDIO_MODEL and the loaded model", async () => {
    const { completeJson, setAppPreferences } = await load("env-model");
    const sentTo = lmStudio();
    await expect(completeJson(options)).resolves.toMatchObject({ model: "env-model" });

    await setAppPreferences({ lmStudioModel: "chosen-model" });

    await expect(completeJson(options)).resolves.toMatchObject({ ok: true, model: "chosen-model" });
    expect(sentTo).toEqual(["env-model", "chosen-model"]);
  });

  it("uses the loaded model once Automatic is saved, even with LM_STUDIO_MODEL set", async () => {
    const { completeJson, getPinnedModel, setAppPreferences } = await load("env-model");
    lmStudio();

    await setAppPreferences({ lmStudioModel: "" });

    await expect(getPinnedModel()).resolves.toEqual({ id: "", source: "automatic" });
    await expect(completeJson(options)).resolves.toMatchObject({ ok: true, model: "loaded-model" });
  });

  it("refuses to save a model LM Studio does not offer", async () => {
    await load();
    lmStudio();
    const { POST } = await import("@/app/api/settings/lm-studio/route");
    const save = (model: string) => POST(new Request("http://localhost/api/settings/lm-studio", { method: "POST", body: JSON.stringify({ model }) }));

    expect((await save("not-downloaded")).status).toBe(400);
    expect((await save("text-embedding-nomic")).status).toBe(400);
    const accepted = await save("chosen-model");

    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toEqual({ pinned: { id: "chosen-model", source: "settings" } });
  });
});
