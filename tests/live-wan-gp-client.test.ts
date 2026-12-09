import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";

const mcp = vi.hoisted(() => ({
  callTool: vi.fn(),
  connect: vi.fn(),
  listTools: vi.fn(),
  loadCheckpointIndex: vi.fn(),
}));

vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  return { config: { ...config, WANGP_CKPTS_ROOT: "C:\\fixture\\ckpts" } };
});

vi.mock("@/lib/wan-gp/api-v2", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/wan-gp/api-v2")>(),
  loadCheckpointIndex: mcp.loadCheckpointIndex,
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
  Client: class {
    callTool = mcp.callTool;
    connect = mcp.connect;
    listTools = mcp.listTools;
  },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
  StreamableHTTPClientTransport: class {},
}));

import { LiveWanGpClient } from "@/lib/wan-gp/live-client";
import { config } from "@/lib/config";

function model(modelType: string) {
  return { model_type: modelType, name: modelType, family: "fixture", main_output: ["image"], inputs: ["text"] };
}

function result(value: unknown) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: { result: value } };
}

describe("LiveWanGpClient", () => {
  beforeEach(() => {
    mcp.callTool.mockReset();
    mcp.connect.mockReset();
    mcp.listTools.mockReset();
    mcp.loadCheckpointIndex.mockReset().mockResolvedValue(undefined);
  });

  it("collects every bounded model page advertised by current Wan2GP", async () => {
    mcp.listTools.mockResolvedValue({ tools: [{ name: "wangp_list_models", inputSchema: { type: "object", properties: { limit: {}, offset: {} } } }] });
    mcp.callTool.mockImplementation(({ arguments: args }) => Promise.resolve(result(args.offset === 0
      ? Array.from({ length: 10 }, (_, index) => model(`page-one-${index}`))
      : [model("target-on-page-two")])));

    const models = await new LiveWanGpClient("http://wan-gp.test/mcp").listModels("image");

    expect(models.map((item) => item.modelType)).toContain("target-on-page-two");
    expect(mcp.callTool).toHaveBeenNthCalledWith(2, { name: "wangp_list_models", arguments: { main_output: "image", include_availability: true, limit: 10, offset: 10 } });
  });

  it("keeps the legacy single-call contract when pagination is not advertised", async () => {
    mcp.listTools.mockResolvedValue({ tools: [{ name: "wangp_list_models", inputSchema: { type: "object", properties: {} } }] });
    mcp.callTool.mockResolvedValue(result([model("legacy-model")]));

    await new LiveWanGpClient("http://wan-gp.test/mcp").listModels("image");

    expect(mcp.callTool).toHaveBeenCalledOnce();
    expect(mcp.callTool).toHaveBeenCalledWith({ name: "wangp_list_models", arguments: { main_output: "image", include_availability: true } });
  });

  it("preserves native mask declarations from full and hidden model definitions", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ arguments: args }) => Promise.resolve(result(args.arguments?.property
      ? { [args.arguments.property]: args.arguments.property === "inpaint_video_prompt_type" ? "VAG" : true }
      : { architecture: "qwen_image_edit_plus2_20B", other_declarations: ["inpaint_support", "inpaint_video_prompt_type"] })));
    const schema = await new LiveWanGpClient("http://wan-gp.test/mcp").getModelSchema("variant");
    expect(schema.model_def).toMatchObject({ architecture: "qwen_image_edit_plus2_20B", inpaint_support: true, inpaint_video_prompt_type: "VAG" });
  });

  it("reports missing Magic Mask tools without claiming support", async () => {
    mcp.listTools.mockResolvedValue({ tools: [] });
    expect(await new LiveWanGpClient("http://wan-gp.test/mcp").getMaskSupport()).toMatchObject({ supported: false, fake: false });
    expect(mcp.callTool).not.toHaveBeenCalled();
  });

  function maskTools(output: { status: string; output_file?: string; media_id?: string; error?: string }, downloadUrl = "http://wan-gp.test/mask-download") {
    mcp.listTools.mockResolvedValue({ tools: ["wangp_toolbox", "wangp_models", "wangp_model", "wangp_session"].map((name) => ({ name, inputSchema: { type: "object", properties: {} } })) });
    mcp.callTool.mockImplementation(({ name, arguments: args }) => {
      if (name === "wangp_session") return Promise.resolve(result({ url: downloadUrl }));
      if (!args.action) return Promise.resolve(result({ actions: [{ name: "create_mask" }, { name: "add_to_gallery" }] }));
      if (args.arguments === null) return Promise.resolve(result({ action: { parameters: { properties: args.action === "create_mask" ? { media_id: {}, keywords: {} } : { path: {} } } } }));
      if (args.action === "add_to_gallery") return Promise.resolve(result({ status: "done", media_ids: ["source-id"], error: "" }));
      return Promise.resolve(result(output));
    });
  }

  it("discovers exact mask contracts and downloads agent-workspace masks only from the MCP origin", async () => {
    maskTools({ status: "done", output_file: "@documents/face_mask.png", media_id: "mask-id", error: "" });
    const fetchMock = vi.fn().mockResolvedValue(new Response(Buffer.from("mask bytes")));
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect(await new LiveWanGpClient("http://wan-gp.test/mcp").createImageMask("C:\\source.png", ["woman's face"])).toEqual(Buffer.from("mask bytes"));
      expect(mcp.callTool).toHaveBeenCalledWith({ name: "wangp_toolbox", arguments: { action: "create_mask", arguments: { media_id: "source-id", keywords: ["woman's face"] } } }, undefined, expect.objectContaining({ timeout: config.WANGP_GENERATION_TIMEOUT_MS }));
      expect(mcp.callTool).toHaveBeenCalledWith({ name: "wangp_session", arguments: { action: "create_file_download", arguments: { source: "mask-id" } } });
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects cross-origin download URLs and explicit masking errors", async () => {
    maskTools({ status: "done", output_file: "@documents/face_mask.png", media_id: "mask-id" }, "http://another-host.test/private");
    await expect(new LiveWanGpClient("http://wan-gp.test/mcp").createImageMask("C:\\source.png", ["face"])).rejects.toThrow(/unauthorized/);
    maskTools({ status: "error", error: "SAM3 weights unavailable" });
    await expect(new LiveWanGpClient("http://wan-gp.test/mcp").createImageMask("C:\\source.png", ["face"])).rejects.toThrow("SAM3 weights unavailable");
  });

  it("merges controls from the current full model definition", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_get_model_schema", inputSchema: { type: "object", properties: { model_type: {} } } },
      { name: "wangp_get_model", inputSchema: { type: "object", properties: { model_type: {} } } },
    ] });
    mcp.callTool
      .mockResolvedValueOnce(result({ metadata: { capabilities: { lora: true } } }))
      .mockResolvedValueOnce(result({ sample_solvers: [["Default", "default"]], metadata: { setting_values: { sample_solver: { choices: [["Default", "default"]] } } } }));

    const schema = await new LiveWanGpClient("http://wan-gp.test/mcp").getModelSchema("qwen-edit");

    expect(schema).toMatchObject({ model_def: { sample_solvers: [["Default", "default"]] }, metadata: { capabilities: { lora: true }, setting_values: { sample_solver: { choices: [["Default", "default"]] } } } });
  });

  it("keeps the compact schema when optional definition discovery fails", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_get_model_schema", inputSchema: { type: "object", properties: { model_type: {} } } },
      { name: "wangp_get_model", inputSchema: { type: "object", properties: { model_type: {} } } },
    ] });
    mcp.callTool
      .mockResolvedValueOnce(result({ metadata: { model_type: "legacy-model" } }))
      .mockRejectedValueOnce(new Error("Definition is unavailable"));

    await expect(new LiveWanGpClient("http://wan-gp.test/mcp").getModelSchema("legacy-model"))
      .resolves.toEqual({ metadata: { model_type: "legacy-model" } });
  });

  it("completes compact v2 search rows from each model's capabilities", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ name, arguments: args }) => {
      if (name === "wangp_models") return Promise.resolve(result({ status: "done", models: [
        { model_type: "flux2_klein_9b", name: "Flux 2 Klein 9B", accelerated: "native" },
        { model_type: "broken", name: "Broken", accelerated: "none" },
      ], count: 2, has_more: false }));
      if (args.model_type === "broken") return Promise.resolve({ isError: true, content: [{ type: "text", text: "unknown model" }] });
      return Promise.resolve(result({ metadata: { model_type: "flux2_klein_9b", name: "Flux 2 Klein 9B", family: "flux2", main_output: ["image"], inputs: ["text", "image"], finetune: false, media_inputs: { image: ["reference"] } } }));
    });
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const models = await client.listModels("image");
    const metadata = await client.getModelMetadata("flux2_klein_9b");

    expect(models).toEqual([{ modelType: "flux2_klein_9b", name: "Flux 2 Klein 9B", family: "flux2", output: "image", inputs: ["text", "image"], finetune: false, availability: "available" }]);
    expect(metadata).toMatchObject({ family: "flux2", media_inputs: { image: { reference: true } } });
    expect(mcp.callTool.mock.calls.filter(([call]) => call.arguments.model_type === "flux2_klein_9b")).toHaveLength(1);
  });

  it("submits v2 generation as one flat settings object", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_generate", inputSchema: { type: "object", properties: { settings: {}, wait: { type: "boolean", default: true, const: true }, timeout_s: {}, event_limit: {} } } },
    ] });
    mcp.callTool.mockResolvedValue(result({ job_id: "job-1", done: true, result: { success: true, generated_files: ["out.png"], errors: [] } }));
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const { jobId } = await client.generate("flux2_klein_9b", { prompt: "a cat" });

    expect(mcp.callTool).toHaveBeenCalledOnce();
    expect(mcp.callTool.mock.calls[0][0]).toEqual({ name: "wangp_generate", arguments: { settings: { prompt: "a cat", model_type: "flux2_klein_9b" }, wait: true, event_limit: 0, timeout_s: 2 } });
    await expect(client.getJob(jobId)).resolves.toMatchObject({ status: "completed", outputPaths: ["out.png"] });
  });

  it("hands a still-running blocking render to polling so its phases reach the Jobs screen", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_generate", inputSchema: { type: "object", properties: { settings: {}, wait: { type: "boolean", default: true, const: true }, timeout_s: {}, event_limit: {} } } },
      { name: "wangp_session", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ name }) => Promise.resolve(name === "wangp_generate"
      ? result({ job_id: "job-7", done: false, status: "timeout", waiting_timed_out: true, result: null, progress: { phase: "loading_model", status: "Prompt 1/1, Loading Model" } })
      : result({ job_id: "job-7", done: false, result: null, progress: { phase: "inference", status: "Denoising", current_step: 3, total_steps: 8 } })));
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const { jobId } = await client.generate("flux2_klein_9b", { prompt: "a cat" });

    expect(jobId).toBe("job-7");
    await expect(client.getJob(jobId)).resolves.toMatchObject({ status: "running", progressPercent: 37.5, statusMessage: "Denoising · step 3/8" });
    expect(mcp.callTool.mock.calls.at(-1)?.[0]).toEqual({ name: "wangp_session", arguments: { action: "get_job", arguments: { job_id: "job-7" } } });
  });

  it("reads hidden checkpoint and metadata properties without breaking older definitions", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.loadCheckpointIndex.mockResolvedValue({ has: (name: string) => name === "base.safetensors", size: 1 });
    mcp.callTool.mockImplementation(({ name, arguments: args }) => {
      if (name === "wangp_models") return Promise.resolve(result({ models: [model("edit")], has_more: false }));
      if (args.arguments.property === "URLs") return Promise.resolve(result({ URLs: "base" }));
      if (args.arguments.property === "metadata") return Promise.resolve(result({ metadata: { setting_values: { video_prompt_type: { image_ref_choices: { choices: [["Reference", "KI"]] } } } } }));
      if (args.model_type === "base") return Promise.resolve(result({ URLs: ["https://example.test/base.safetensors"], metadata: {} }));
      return Promise.resolve(result({ model_type: "edit", other_declarations: ["URLs", "metadata"], sample_solvers: [["Default", "default"]] }));
    });
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const models = await client.listModels("image");
    const [schema, availability] = await Promise.all([client.getModelSchema("edit"), client.getModelAvailability("edit")]);

    expect(models[0].availability).toBe("available");
    expect(availability.status).toBe("available");
    expect(schema).toMatchObject({ metadata: { setting_values: { video_prompt_type: { image_ref_choices: { choices: [["Reference", "KI"]] } } } }, model_def: { sample_solvers: [["Default", "default"]] } });
    expect(mcp.callTool.mock.calls.filter(([call]) => call.arguments.model_type === "edit" && call.arguments.arguments.property === "URLs")).toHaveLength(1);
    expect(mcp.callTool.mock.calls.filter(([call]) => call.arguments.model_type === "base")).toHaveLength(1);
  });

  it("does not classify an unreadable checkpoint declaration as a missing model", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.loadCheckpointIndex.mockResolvedValue({ has: () => true, size: 1 });
    mcp.callTool.mockImplementation(({ name, arguments: args }) => {
      if (name === "wangp_models") return Promise.resolve(result({ models: [model("broken"), model("installed")], has_more: false }));
      if (args.model_type === "broken") return Promise.reject(new Error("Declaration unavailable"));
      return Promise.resolve(result({ URLs: ["https://example.test/installed.safetensors"] }));
    });
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    expect(await client.listModels("image")).toMatchObject([{ modelType: "broken", availability: "partial" }, { modelType: "installed", availability: "available" }]);
    await expect(client.getModelAvailability("broken")).resolves.toMatchObject({ status: "partial", reason: expect.stringContaining("declarations") });
  });

  it("resolves compact synchronous gallery outputs under the configured output root", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_generate", inputSchema: { type: "object", properties: { settings: {}, wait: { const: true } } } },
    ] });
    mcp.callTool.mockResolvedValue(result({ job_id: "compact", done: true, status: "done", result: { success: true, gallery_items: [{ media_id: "image_1", path: "@outputs\\scene\\image.png" }] } }));
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const { jobId } = await client.generate("fixture", { prompt: "a cat" });

    await expect(client.getJob(jobId)).resolves.toMatchObject({ status: "completed", outputPaths: [path.join(config.WANGP_OUTPUT_ROOT, "scene", "image.png")] });
  });

  it("resolves media-ID-only polled outputs through authorized file metadata", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ arguments: args }) => Promise.resolve(result(args.action === "get_job"
      ? { job_id: "compact", done: true, status: "done", result: { success: true, gallery_items: [{ media_id: "video_1" }, { media_id: "video_2", path: "@outputs/second.mp4" }] } }
      : { path: "@outputs/first.mp4", filename: "first.mp4" })));

    await expect(new LiveWanGpClient("http://wan-gp.test/mcp").getJob("compact")).resolves.toMatchObject({
      status: "completed", outputPaths: [path.join(config.WANGP_OUTPUT_ROOT, "first.mp4"), path.join(config.WANGP_OUTPUT_ROOT, "second.mp4")],
    });
    expect(mcp.callTool).toHaveBeenLastCalledWith({ name: "wangp_session", arguments: { action: "create_file_download", arguments: { source: "video_1" } } });
  });

  it("surfaces media resolution failures rather than completing with no output", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ arguments: args }) => args.action === "get_job"
      ? Promise.resolve(result({ job_id: "compact", done: true, result: { success: true, gallery_items: [{ media_id: "video_1" }] } }))
      : Promise.reject(new Error("Output is no longer authorized")));

    await expect(new LiveWanGpClient("http://wan-gp.test/mcp").getJob("compact")).rejects.toThrow("Output is no longer authorized");
  });

  it("submits v2 generation without waiting when the server allows async jobs", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_generate", inputSchema: { type: "object", properties: { settings: {}, wait: { type: "boolean", default: true } } } },
    ] });
    mcp.callTool.mockResolvedValue(result({ job_id: "job-2", done: false }));

    const { jobId } = await new LiveWanGpClient("http://wan-gp.test/mcp").generate("flux2_klein_9b", { prompt: "a cat" });

    expect(jobId).toBe("job-2");
    expect(mcp.callTool.mock.calls[0][0]).toEqual({ name: "wangp_generate", arguments: { settings: { prompt: "a cat", model_type: "flux2_klein_9b" }, wait: false } });
  });

  it("preserves the earlier v2 wrapped generation and cancellation contract", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_generate", inputSchema: { type: "object", properties: { action: {}, arguments: {} } } },
    ] });
    mcp.callTool.mockImplementation(({ name, arguments: args }) => Promise.resolve(result(
      name === "wangp_generate" && args.arguments === null
        ? { action: { parameters: { properties: { wait: { type: "boolean" } } } } }
        : args.action === "get_job"
          ? { job_id: "wrapped", done: false, result: null, progress: { current_step: 2, total_steps: 4, status: "Rendering" } }
          : { job_id: "wrapped", done: false },
    )));
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    await expect(client.generate("fixture", { prompt: "a cat" })).resolves.toEqual({ jobId: "wrapped" });
    expect(mcp.callTool.mock.calls[1][0]).toEqual({ name: "wangp_generate", arguments: { action: "generate", arguments: { source: { prompt: "a cat", model_type: "fixture" }, wait: false } } });
    await expect(client.getJob("wrapped")).resolves.toMatchObject({ status: "running", progressPercent: 50 });
    await client.cancelJob("wrapped");
    expect(mcp.callTool).toHaveBeenLastCalledWith({ name: "wangp_session", arguments: { action: "cancel_job", arguments: { job_id: "wrapped" } } });
  });

  it("preserves v1 submission, polling, and cancellation", async () => {
    mcp.listTools.mockResolvedValue({ tools: [{ name: "wangp_list_models", inputSchema: { type: "object", properties: {} } }] });
    mcp.callTool.mockImplementation(({ name }) => Promise.resolve(result(name === "wangp_get_job"
      ? { job_id: "legacy", done: true, result: { success: true, generated_files: ["legacy.png"] } }
      : { job_id: "legacy" })));
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    await expect(client.generate("fixture", { prompt: "a cat" })).resolves.toEqual({ jobId: "legacy" });
    await expect(client.getJob("legacy")).resolves.toMatchObject({ status: "completed", outputPaths: ["legacy.png"] });
    await client.cancelJob("legacy");

    expect(mcp.callTool.mock.calls.map(([call]) => call)).toEqual([
      { name: "wangp_generate", arguments: { source: { prompt: "a cat", model_type: "fixture" }, wait: false } },
      { name: "wangp_get_job", arguments: { job_id: "legacy" } },
      { name: "wangp_cancel_job", arguments: { job_id: "legacy" } },
    ]);
  });

  it("serializes v2 cursor searches so one model cannot invalidate another model's cursor", async () => {
    mcp.listTools.mockResolvedValue({ tools: [
      { name: "wangp_models", inputSchema: { type: "object", properties: {} } },
      { name: "wangp_model", inputSchema: { type: "object", properties: {} } },
    ] });
    mcp.callTool.mockImplementation(({ arguments: args }) => {
      const modelType = String(args.model_type);
      const cursor = (args.arguments as { cursor?: string }).cursor;
      return Promise.resolve(result(cursor
        ? { loras: [`${modelType}-two.safetensors`], has_more: false }
        : { loras: [`${modelType}-one.safetensors`], has_more: true, next_cursor: `${modelType}-cursor` }));
    });
    const client = new LiveWanGpClient("http://wan-gp.test/mcp");

    const [first, second] = await Promise.all([client.listLoras("first-model"), client.listLoras("second-model")]);

    expect(first.loras).toEqual(["first-model-one.safetensors", "first-model-two.safetensors"]);
    expect(second.loras).toEqual(["second-model-one.safetensors", "second-model-two.safetensors"]);
    expect(mcp.callTool.mock.calls.map(([call]) => [call.arguments.model_type, call.arguments.arguments.cursor]))
      .toEqual([
        ["first-model", undefined],
        ["first-model", "first-model-cursor"],
        ["second-model", undefined],
        ["second-model", "second-model-cursor"],
      ]);
  });
});