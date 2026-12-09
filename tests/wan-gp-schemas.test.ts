import { describe, expect, it } from "vitest";
import { mergeWanGpModelDefinition, modelListSchema, parseLoraCatalog, parseLoraCatalogResponse, parseWanGpJobSnapshot, parseWanGpStructuredContent, parseWanGpTextContent } from "@/lib/wan-gp/schemas";

describe("WanGP MCP response normalization", () => {
  it("normalizes upstream snake-case model metadata", () => {
    expect(modelListSchema.parse([{ model_type: "ltx2_22B", name: "LTX-2", family: "ltx2", main_output: "video", inputs: ["text", "image"] }])[0]).toMatchObject({ modelType: "ltx2_22B", output: "video" });
  });

  it("normalizes current array-valued output metadata", () => {
    expect(modelListSchema.parse([{ model_type: "ltx2_22B", name: "LTX-2", family: "ltx2", main_output: ["video"], inputs: ["text", "image"], availability: { status: "available" } }])[0]).toMatchObject({ modelType: "ltx2_22B", output: "video", availability: "available" });
  });

  it("combines FastMCP list results returned as separate text blocks", () => {
    expect(parseWanGpTextContent([
      { type: "text", text: JSON.stringify({ model_type: "qwen_image_20B" }) },
      { type: "text", text: JSON.stringify({ model_type: "ltx2_22B" }) },
    ])).toEqual([{ model_type: "qwen_image_20B" }, { model_type: "ltx2_22B" }]);
  });

  it("unwraps FastMCP structured results without unwrapping job snapshots", () => {
    expect(parseWanGpStructuredContent({ result: [{ model_type: "ltx2_22B" }] })).toEqual([{ model_type: "ltx2_22B" }]);
    const snapshot = { job_id: "abc", done: true, result: { success: true } };
    expect(parseWanGpStructuredContent(snapshot)).toBe(snapshot);
  });

  it("projects controls moved into the full model definition", () => {
    expect(mergeWanGpModelDefinition(
      { metadata: { capabilities: { lora: true } } },
      { sample_solvers: [["Default", "default"]], guidance_max_phases: 1, no_negative_prompt: true, URLs: ["not-projected"], metadata: { setting_values: { sample_solver: { choices: [["Default", "default"]] } } } },
    )).toEqual({
      metadata: { capabilities: { lora: true }, setting_values: { sample_solver: { choices: [["Default", "default"]] } }, },
      model_def: { sample_solvers: [["Default", "default"]], guidance_max_phases: 1, no_negative_prompt: true },
    });
  });

  it("extracts safe LoRA filenames from supported catalog shapes", () => {
    expect(parseLoraCatalog({ loras: [
      "style.safetensors",
      { filename: "motion.sft" },
      "portraits/editorial.safetensors",
      "motion\\camera.sft",
      "../unsafe.safetensors",
      "nested/../../unsafe.safetensors",
      "/absolute.safetensors",
      "C:\\absolute.safetensors",
    ] })).toEqual(["motion.sft", "motion\\camera.sft", "portraits/editorial.safetensors", "style.safetensors"]);
  });

  it("normalizes native typed acceleration presets", () => {
    const catalog = parseLoraCatalogResponse({ loras: ["lightning.safetensors"], acceleration_presets: [{ id: "fast", label: "Fast 4", workflow_types: ["image-create"], loras: [{ filename: "lightning.safetensors", multiplier: 1 }], settings: { num_inference_steps: 4, guidance_scale: 1 } }] }, "qwen_image_20B");
    expect(catalog.accelerationPresets?.[0]).toMatchObject({ id: "fast", modelTypes: ["qwen_image_20B"], workflowTypes: ["image-create"], settings: { numInferenceSteps: 4, guidanceScale: 1 }, source: "mcp", confidence: "authoritative" });
  });

  it("normalizes completed MCP job snapshots and generated files", () => {
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: true, cancel_requested: false, events: [], result: { success: true, cancelled: false, generated_files: ["C:\\outputs\\clip.mp4"], errors: [] } })).toMatchObject({ id: "abc", status: "completed", outputPaths: ["C:\\outputs\\clip.mp4"] });
  });

  it("uses current top-level phase progress even when events are omitted", () => {
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, progress: { phase: "denoising", status: "Rendering", current_step: 3, total_steps: 8, progress: 1 } }))
      .toMatchObject({ status: "running", progressPercent: 37.5, statusMessage: "Rendering · step 3/8" });
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, progress: { current_step: 1, total_steps: null } }).progressPercent).toBeUndefined();
  });

  it("describes the phase, step and video window without the web UI's queue counter", () => {
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, progress: { phase: "loading_model", status: "Prompt 2/3, Loading Model" } }).statusMessage).toBe("Loading Model");
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, progress: { phase: "decoding", status: "" } }).statusMessage).toBe("Decoding");
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, progress: { phase: "inference", status: "Denoising 4/20", current_step: 4, total_steps: 20, window_index: 2, window_count: 3 } }).statusMessage).toBe("Denoising 4/20 · window 2/3");
  });

  it("preserves legacy event progress and queued snapshots", () => {
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, events: [{ kind: "progress", data: { progress: 25, status: "Rendering" } }] }))
      .toMatchObject({ status: "running", progressPercent: 25, statusMessage: "Rendering" });
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false }).status).toBe("queued");
  });

  it("surfaces interrupted and uncertain recovered jobs instead of polling forever", () => {
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: true, status: "interrupted" }).status).toBe("cancelled");
    expect(parseWanGpJobSnapshot({ job_id: "abc", done: false, status: "unknown_after_restart", note: "Inspect queue and gallery before retrying." }))
      .toMatchObject({ status: "failed", error: "Inspect queue and gallery before retrying." });
  });
});