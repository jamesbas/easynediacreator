import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/runtime/model-cache", () => ({
  getModels: async () => [
    { key: "fibo2", workflowType: "image-create", modelType: "fibo2_dev" },
    { key: "fibo2-edit", workflowType: "image-edit", modelType: "fibo2_edit_turbo" },
  ],
}));
vi.mock("@/lib/prompt-enhancer/images", () => ({ resolveEnhancerImages: async () => [] }));

async function enhanceWith(answer: unknown, request: Record<string, unknown> = {}) {
  vi.resetModules();
  vi.stubEnv("LM_STUDIO_BASE_URL", "http://127.0.0.1:1234/v1");
  vi.stubEnv("LM_STUDIO_MODEL", "");
  const bodies: Array<{ messages: Array<{ role: string; content: string }>; response_format: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/api/v0/models")) return Response.json({ data: [{ id: "local-fibo-writer", state: "loaded", type: "llm" }] });
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
  }));
  const { enhancePrompt, enhancePromptRequestSchema } = await import("@/lib/prompt-enhancer/enhance");
  const result = await enhancePrompt(enhancePromptRequestSchema.parse({ workflowType: "image-create", modelKey: "fibo2", prompt: 'A blue ceramic mug labeled "TEA", space on the right.', ...request }));
  return { result, bodies };
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Fibo structured prompt enhancement", () => {
  const caption = { short_description: 'A matte blue ceramic mug labeled "TEA".', objects: [{ description: "A matte blue ceramic mug", location: "left" }], lighting: { conditions: "soft window light", direction: "from the left" }, text_render: [{ text: "TEA", location: "on the mug", typography: "bold sans-serif" }] };

  it("returns inspectable VGL JSON, not prose or an escaped JSON string", async () => {
    const { result, bodies } = await enhanceWith(caption);
    expect(result.family).toBe("fibo");
    expect(JSON.parse(result.prompt)).toEqual(caption);
    expect(result.prompt).toContain("\n");
    const system = bodies[0].messages[0].content;
    expect(system).toContain("VGL");
    expect(system).toContain("Do not invent numeric coordinates");
    expect(system).toContain("exact supplied lettering");
    expect(bodies[0].response_format).toMatchObject({ type: "json_schema", json_schema: { schema: { required: ["short_description"] } } });
  });

  it("returns a desired-result caption plus concise local edit instruction", async () => {
    const edit = { structured_caption: { short_description: "The jacket is dark green." }, edit_instruction: "The jacket in <image_1> is dark green." };
    const { result, bodies } = await enhanceWith(edit, { workflowType: "image-edit", modelKey: "fibo2-edit", hasSourceImage: true });
    expect(JSON.parse(result.prompt)).toEqual(edit);
    expect(bodies[0].messages[0].content).toContain("avoid long lists");
    expect(bodies[0].messages[0].content).not.toContain("what must stay exactly as it is");
  });

  it("uses edit JSON for reference-conditioned creation too", async () => {
    const edit = { structured_caption: caption, edit_instruction: "Place the mug from <image_1> on the left." };
    const { result } = await enhanceWith(edit, { referenceCount: 1 });
    expect(JSON.parse(result.prompt)).toEqual(edit);
  });

  it("uses scene JSON when Dev's edit workflow has no input images", async () => {
    const { result } = await enhanceWith(caption, { workflowType: "image-edit", modelKey: "fibo2-dev-edit" });
    expect(JSON.parse(result.prompt)).toEqual(caption);
  });

  it("rejects a prose wrapper rather than treating it as a valid scene", async () => {
    await expect(enhanceWith({ prompt: "masterpiece, 8K, a mug" })).rejects.toThrow(/wrong shape/);
  });

  it("never truncates oversized JSON into an invalid prompt", async () => {
    await expect(enhanceWith({ short_description: "A mug. ".repeat(700) })).rejects.toThrow(/cannot be safely truncated/);
  });
});
