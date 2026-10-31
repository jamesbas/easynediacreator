import { describe, expect, it } from "vitest";
import { getFaceSwapKind } from "@/lib/face-swap-preset";
import { imageEditRequestSchema } from "@/lib/requests";

describe("face-swap eligibility", () => {
  const model = (logicalKey: string, modelType: string, displayName = modelType, architecture?: string) => ({ logicalKey, modelType, displayName, schema: architecture ? { model_def: { architecture } } : {} });

  it("accepts only the supported checkpoints, including architecture-backed variants", () => {
    expect(getFaceSwapKind(model("qwen-image-edit", "qwen_image_edit_plus2_20B"))).toBe("qwen");
    expect(getFaceSwapKind(model("qwen-image-edit", "quantized-2511", "Custom checkpoint", "qwen_image_edit_plus2_20B"))).toBe("qwen");
    expect(getFaceSwapKind(model("krea-2-edit", "krea2_turbo_identity_edit_v2"))).toBe("krea");
    expect(getFaceSwapKind(model("krea-2-edit", "variant", "Krea 2 Turbo Edit Identity v2"))).toBe("krea");
    expect(getFaceSwapKind(model("qwen-image-edit", "qwen_image_edit_plus_20B"))).toBeUndefined();
    expect(getFaceSwapKind(model("krea-2-edit", "krea2_turbo_general_edit_v2"))).toBeUndefined();
    expect(getFaceSwapKind(model("krea-2-edit", "krea2_turbo_edit", "Krea 2 Turbo Identity Edit v1.2"))).toBeUndefined();
    expect(getFaceSwapKind(model("fibo2-edit", "fibo2_edit_turbo"))).toBeUndefined();
  });

  it("accepts Krea swaps without additional LoRAs and rejects presets and Fibo", () => {
    const request = { prompt: "Swap face", modelKey: "krea-2-edit", sourceUploadId: crypto.randomUUID(), referenceUploadIds: [crypto.randomUUID()], faceSwap: true };
    expect(imageEditRequestSchema.parse(request).loras).toEqual([]);
    expect(() => imageEditRequestSchema.parse({ ...request, modelKey: "fibo2-edit" })).toThrow(/requires Qwen 2511/);
    expect(() => imageEditRequestSchema.parse({ ...request, loraPresetId: "fast" })).toThrow(/acceleration preset/);
  });
});
