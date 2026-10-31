import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/masks/route";
import { getModels, clearModelCache } from "@/lib/runtime/model-cache";
import { FakeWanGpClient } from "@/lib/wan-gp/fake-client";
import { setWanGpClientForTests } from "@/lib/wan-gp";
import { getUpload, resetUploadsForTests, storeImageUpload } from "@/lib/uploads/storage";
import { runMaskGpuTask } from "@/lib/services/job-runner";

const folders: string[] = [];
beforeEach(() => { clearModelCache(); resetUploadsForTests(); setWanGpClientForTests(new FakeWanGpClient()); });
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => fs.rm(folder, { recursive: true, force: true })));
  resetUploadsForTests();
});

describe("automatic mask suggestions", () => {
  it("labels fixture support and produces a source-bound mask without submitting a generation job", async () => {
    expect(await (await GET()).json()).toEqual({ supported: true, fake: true });
    const source = await storeImageUpload(await sharp({ create: { width: 64, height: 48, channels: 3, background: "#123456" } }).png().toBuffer(), { width: 64, height: 48, mime: "image/png", extension: "png" });
    folders.push(path.dirname(source.path));
    const response = await POST(new Request("http://localhost/api/masks", { method: "POST", body: JSON.stringify({ modelKey: "krea-2-edit", sourceUploadId: source.id, description: "woman's face" }) }));
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body).toMatchObject({ fake: true, upload: { width: 64, height: 48, maskSourceId: source.id } });
    folders.push(path.dirname(getUpload(body.upload.id)!.path));
    const { data } = await sharp(getUpload(body.upload.id)!.path).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(data.some((value) => value === 255)).toBe(true);
    expect(data.some((value) => value === 0)).toBe(true);
  });

  it("rejects Fibo, missing sources, ambiguous source selection and empty descriptions", async () => {
    for (const payload of [
      { modelKey: "fibo2-edit", sourceUploadId: crypto.randomUUID(), description: "face" },
      { modelKey: "qwen-image-edit", sourceUploadId: crypto.randomUUID(), description: "face" },
      { modelKey: "qwen-image-edit", sourceUploadId: crypto.randomUUID(), sourceAssetId: crypto.randomUUID(), description: "face" },
      { modelKey: "qwen-image-edit", sourceUploadId: crypto.randomUUID(), description: "" },
    ]) {
      const response = await POST(new Request("http://localhost/api/masks", { method: "POST", body: JSON.stringify(payload) }));
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect((await response.json()).error).toBeTruthy();
    }
    expect((await getModels()).find((model) => model.key === "fibo2-edit")).toBeDefined();
  });

  it("prevents simultaneous GPU suggestions and releases the reservation after an error", async () => {
    let release!: () => void;
    const pending = runMaskGpuTask(() => new Promise<void>((resolve) => { release = resolve; }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(runMaskGpuTask(async () => "second")).rejects.toThrow(/GPU is busy/);
    release();
    await pending;
    await expect(runMaskGpuTask(async () => { throw new Error("SAM3 unavailable"); })).rejects.toThrow("SAM3 unavailable");
    await expect(runMaskGpuTask(async () => "ready")).resolves.toBe("ready");
  });
});
