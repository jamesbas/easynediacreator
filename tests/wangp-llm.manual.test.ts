import { describe, expect, it, vi } from "vitest";

const runLive = process.env.WANGP_LLM_LIVE_TEST === "true";

/**
 * Loads WanGP's real engine (about 10 GB of VRAM), so it stays out of the
 * default run. Run it with WanGP idle — not mid-render:
 *
 *   $env:WANGP_LLM_LIVE_TEST="true"; npx vitest run tests/wangp-llm.manual.test.ts
 *
 * Set WANGP_LLM_APP_DIR (and WANGP_LLM_ENGINE) first if WanGP is not at the
 * default Pinokio path. The last case ends the server, as a render would.
 */
describe.runIf(runLive)("live prompt enhancement on WanGP's engine", () => {
  const load = async () => {
    vi.stubEnv("PROMPT_ENHANCER_ENGINE", "wangp");
    return import("@/lib/prompt-enhancer/enhance");
  };

  it("loads the engine and rewrites an image prompt", async () => {
    const { enhancePrompt } = await load();
    const result = await enhancePrompt({
      workflowType: "image-create",
      modelKey: "qwen-image",
      prompt: "a lighthouse keeper watching a storm",
      durationSeconds: 15,
      hasStartFrame: false,
      hasEndFrame: false,
      hasSourceImage: false,
      referenceCount: 0,
    });
    expect(result.model).toMatch(/^wangp\//);
    expect(result.prompt.length).toBeGreaterThan("a lighthouse keeper watching a storm".length);
    expect(result.prompt.length).toBeLessThanOrEqual(4000);
  }, 900_000);

  it("puts a MiniMax H3 clip in the labelled envelope", async () => {
    const { enhancePrompt } = await load();
    const result = await enhancePrompt({
      workflowType: "video-create",
      modelKey: "minimax_h3_fl2va_pruned_pdd",
      prompt: "a fishing boat leaves the harbour at dawn",
      durationSeconds: 10,
      hasStartFrame: false,
      hasEndFrame: false,
      hasSourceImage: false,
      referenceCount: 0,
    });
    expect(result.prompt).toContain("integrated_multimodal_description");
  }, 300_000);

  it("reads an attached picture through WanGP's vision path", async () => {
    await load();
    const sharp = (await import("sharp")).default;
    const { z } = await import("zod");
    const { completeJson } = await import("@/lib/prompt-enhancer/client");
    const circle = Buffer.from('<svg width="256" height="256"><rect width="256" height="256" fill="#1f4fbf"/><circle cx="128" cy="128" r="70" fill="#ffd400"/></svg>');
    const jpeg = await sharp(circle).jpeg().toBuffer();
    const result = await completeJson({
      system: 'Describe the attached image. Return JSON with one string key, "prompt".',
      user: "Name the shape and both colours.",
      schema: z.object({ prompt: z.string().min(1) }),
      schemaName: "vision",
      jsonSchema: {},
      images: [{ label: "Image 1:", dataUrl: `data:image/jpeg;base64,${jpeg.toString("base64")}` }],
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.ok && result.value.prompt).toMatch(/circle/i);
    expect(result.ok && result.value.prompt).toMatch(/yellow/i);
  }, 300_000);

  it("ends the engine before a render and reports the GPU free", async () => {
    await load();
    const { releaseGpuForGeneration } = await import("@/lib/services/llm-runtime");
    const { getWangpLlmHealth } = await import("@/lib/services/wangp-llm");
    await expect(releaseGpuForGeneration({ jobId: "manual" })).resolves.toEqual([expect.stringMatching(/^wangp\//)]);
    await expect(getWangpLlmHealth()).resolves.toMatchObject({ reachable: false });
  }, 60_000);
});
