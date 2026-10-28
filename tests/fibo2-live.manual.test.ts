import { describe, expect, it } from "vitest";
import { buildFibo2ImageSettings } from "@/lib/wan-gp/adapters/fibo2-image";
import { discoverModels } from "@/lib/wan-gp/discovery";
import { getGenerationControls, validateGenerationControls } from "@/lib/wan-gp/generation-controls";
import { getImageFallbackResolutions } from "@/lib/wan-gp/image-presets";
import { LiveWanGpClient } from "@/lib/wan-gp/live-client";
import { supportsTextToImage } from "@/lib/wan-gp/text-to-image";

describe.runIf(process.env.WANGP_LIVE_TEST === "true")("live Fibo MCP contract (no rendering)", () => {
  it("discovers installed checkpoints and builds valid generation and editing settings", async () => {
    class FiboClient extends LiveWanGpClient {
      override async listModels(output?: "image" | "video") {
        if (output === "video") return [];
        return (await super.listModels(output)).filter((model) => model.family === "fibo2");
      }
    }
    const client = new FiboClient(process.env.WANGP_MCP_URL ?? "http://127.0.0.1:7866/mcp", process.env.WANGP_LORA_ROOT);
    const models = (await discoverModels(client)).filter((model) => model.logicalKey.startsWith("fibo2"));
    console.info("Fibo MCP models:", models.map(({ workflowType, modelType, availability, reason }) => ({ workflowType, modelType, availability, reason })));
    const create = models.find((model) => model.workflowType === "image-create" && model.availability === "available");
    const turbo = models.find((model) => model.workflowType === "image-edit" && model.modelType?.includes("turbo") && model.availability === "available");
    expect(create?.modelType).toBeTruthy();
    expect(turbo?.modelType).toBeTruthy();
    expect(supportsTextToImage(turbo!)).toBe(false);
    for (const model of [create!, turbo!]) {
      const request = { prompt: '{"short_description":"A matte blue mug on a walnut desk."}', negativePrompt: "", modelKey: model.key, steps: Number(model.defaults.num_inference_steps), guidanceScale: typeof model.defaults.guidance_scale === "number" ? model.defaults.guidance_scale : undefined, resolution: "1024x1024", seed: 123, loras: [], advanced: {} };
      validateGenerationControls(request, getGenerationControls(model.schema, model.defaults, { workflow: "image", fallbackResolutions: getImageFallbackResolutions(model.logicalKey), fallbackResolution: "1024x1024" }));
      const settings = model === create
        ? buildFibo2ImageSettings({ ...request, count: 1 }, model.defaults, model.schema, model.modelType!)
        : buildFibo2ImageSettings({ ...request, faceSwap: false, sharpenUnblur: false }, model.defaults, model.schema, model.modelType!, "C:\\input\\source.png");
      expect(settings).toMatchObject({ resolution: "1024x1024", seed: 123 });
      if (model === turbo) {
        expect(settings).toMatchObject({ num_inference_steps: 4, video_prompt_type: "I", image_refs: ["C:\\input\\source.png"] });
        if (settings.guidance_scale !== undefined) expect(settings.guidance_scale).toBe(1);
      }
    }
  }, 120_000);
});
