import { describe, expect, it } from "vitest";
import { config } from "@/lib/config";

describe("configuration", () => {
  it("parses model allow-lists and conservative queue defaults", () => {
    expect(config.enabledModels.imageCreate).toEqual(["qwen-image", "flux-klein-9b", "krea-2", "fibo2"]);
    expect(config.enabledModels.imageEdit).toEqual(["qwen-image-edit", "flux-klein-9b", "krea-2-edit", "fibo2-edit"]);
    expect(config.MAX_ACTIVE_GENERATION_JOBS).toBe(1);
  });
});