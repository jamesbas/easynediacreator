// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageEditForm } from "@/components/forms/image-edit-form";
import { KREA_FACE_SWAP_PROMPT, type FaceSwapKind } from "@/lib/face-swap-preset";
import { imageEditRequestSchema } from "@/lib/requests";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/components/forms/face-mask-editor", () => ({
  FaceMaskEditor: ({ onSave }: { onSave: (mask: Blob) => void }) => <button type="button" onClick={() => onSave(new Blob(["mask"], { type: "image/png" }))}>Save test mask</button>,
}));
const controls = {
  resolutions: [{ label: "1024x1024", value: "1024x1024" }],
  defaultResolution: "1024x1024",
  steps: { min: 1, max: 200, step: 1, defaultValue: 8 },
  solvers: [{ label: "Euler", value: "euler" }],
  schedulers: [],
  defaultSolver: "euler",
};
const model = (key: string, kind?: FaceSwapKind) => ({ key, logicalKey: key, displayName: key, availability: "available", capabilities: ["reference-image"], supportsNegativePrompt: true, faceSwapKind: kind, supportsMask: true, controls, maxReferenceImages: 3, maxReferenceImagesWithSource: 2, loraCatalog: { supported: true, loras: [] }, defaultLoras: [{ name: "unwanted.safetensors", strength: 1 }] });
const models = [model("qwen-image-edit", "qwen"), model("krea-2-edit", "krea"), model("fibo2-edit")];
let fetchMock: ReturnType<typeof vi.fn<(url: string, options?: { body?: string }) => Promise<Response>>>;
beforeEach(() => {
  push.mockReset();
  let uploads = 0;
  fetchMock = vi.fn().mockImplementation(async (url: string, options?: { body?: string }) => {
    if (url === "/api/jobs/image-edit") {
      const parsed = imageEditRequestSchema.safeParse(JSON.parse(options?.body ?? ""));
      return new Response(JSON.stringify(parsed.success ? { job: { id: crypto.randomUUID() } } : { error: parsed.error.issues[0]?.message }), { status: parsed.success ? 202 : 400 });
    }
    return new Response(JSON.stringify(url === "/api/masks" ? { supported: false, fake: false, reason: "Not installed" } : { upload: { id: `00000000-0000-4000-8000-${String(++uploads).padStart(12, "0")}` } }), { status: url === "/api/masks" ? 200 : 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${crypto.randomUUID()}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function fillBatch() {
  const rendered = render(<ImageEditForm models={models} assets={[]} characters={[]} defaultModel="krea-2-edit" promptEnhancerEnabled={false} />);
  fireEvent.click(screen.getByRole("tab", { name: "Batch face swap" }));
  const inputs = rendered.container.querySelectorAll('input[type="file"]');
  fireEvent.change(inputs[0], { target: { files: [new File(["first"], "one.png", { type: "image/png" }), new File(["second"], "two.png", { type: "image/png" })] } });
  fireEvent.change(inputs[1], { target: { files: [new File(["identity"], "face.png", { type: "image/png" })] } });
  return rendered;
}

describe("face-swap batch form", () => {
  it("preserves selected LoRAs and form values for ordinary edits while uploads disable controls", async () => {
    const editable = { ...model("krea-2-edit", "krea"), loraCatalog: { supported: true, loras: ["style.safetensors"] }, defaultLoras: [{ name: "style.safetensors", strength: 0.5 }] };
    const rendered = render(<ImageEditForm models={[editable]} assets={[]} characters={[]} defaultModel="krea-2-edit" promptEnhancerEnabled={false} />);
    fireEvent.change(screen.getByLabelText("Edit prompt"), { target: { value: "Make the background blue" } });
    fireEvent.change(screen.getByLabelText("Negative prompt"), { target: { value: "avoid blur" } });
    fireEvent.change(screen.getByLabelText("Seed"), { target: { value: "987" } });
    fireEvent.change(rendered.container.querySelector('input[type="file"]')!, { target: { files: [new File(["source"], "source.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Edit image" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    const request = JSON.parse(fetchMock.mock.calls.find(([url]) => url === "/api/jobs/image-edit")?.[1]?.body ?? "");
    expect(request).toMatchObject({ faceSwap: false, negativePrompt: "avoid blur", resolution: "1024x1024", seed: 987, loras: [{ name: "style.safetensors", strength: 0.5 }] });
  });

  it("preserves negative prompt, resolution and seed for all six masked Qwen requests", async () => {
    const rendered = render(<ImageEditForm models={models} assets={[]} characters={[]} defaultModel="qwen-image-edit" promptEnhancerEnabled={false} />);
    fireEvent.click(screen.getByRole("tab", { name: "Batch face swap" }));
    fireEvent.change(screen.getByLabelText("Negative prompt"), { target: { value: "avoid blur" } });
    fireEvent.change(screen.getByLabelText("Seed"), { target: { value: "12345" } });
    const inputs = rendered.container.querySelectorAll('input[type="file"]');
    fireEvent.change(inputs[0], { target: { files: Array.from({ length: 6 }, (_, index) => new File(["image"], `source-${index}.png`, { type: "image/png" })) } });
    fireEvent.change(inputs[1], { target: { files: [new File(["identity"], "face.png", { type: "image/png" })] } });
    for (let index = 1; index <= 6; index++) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Edit mask for Source ${index}:`) }));
      fireEvent.click(screen.getByRole("button", { name: "Save test mask" }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Start 6 face swaps" }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    const requests = fetchMock.mock.calls.filter(([url]) => url === "/api/jobs/image-edit").map(([, options]) => JSON.parse(options?.body ?? ""));
    expect(requests).toHaveLength(6);
    expect(new Set(requests.map((request) => request.sourceUploadId)).size).toBe(6);
    expect(new Set(requests.map((request) => request.maskUploadId)).size).toBe(6);
    for (const request of requests) {
      expect(imageEditRequestSchema.safeParse(request).success).toBe(true);
      expect(request).toMatchObject({ faceSwap: true, modelKey: "qwen-image-edit", negativePrompt: "avoid blur", resolution: "1024x1024", seed: 12345 });
      expect(request.maskUploadId).toEqual(expect.any(String));
    }
  });

  it("caps batches at ten sources and returns to one source when leaving the batch tab", () => {
    const rendered = render(<ImageEditForm models={models} assets={[]} characters={[]} defaultModel="krea-2-edit" promptEnhancerEnabled={false} />);
    fireEvent.click(screen.getByRole("tab", { name: "Batch face swap" }));
    const sourceInput = rendered.container.querySelector('input[type="file"]')!;
    fireEvent.change(sourceInput, { target: { files: Array.from({ length: 12 }, (_, index) => new File(["image"], `${index}.png`, { type: "image/png" })) } });
    expect(screen.getByRole("alert")).toHaveTextContent("Only the first 10 valid source images were added.");
    expect(screen.getAllByAltText(/^Source \d+$/)).toHaveLength(10);
    expect(sourceInput).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "Edit image" }));
    expect(screen.getByAltText("Selected source preview")).toBeVisible();
    expect(screen.queryByAltText("Source 2")).not.toBeInTheDocument();
  });

  it("submits each Krea source with a shared reference, default solver and no extra LoRAs", async () => {
    const rendered = fillBatch();
    expect(screen.getByLabelText("Edit prompt")).toHaveValue(KREA_FACE_SWAP_PROMPT);
    expect(screen.getByRole("option", { name: "fibo2-edit" })).toBeDisabled();
    expect(screen.getByText(/No additional LoRAs or acceleration presets/)).toBeVisible();
    fireEvent.submit(rendered.container.querySelector("form")!);
    await waitFor(() => expect(push).toHaveBeenCalled());
    const requests = fetchMock.mock.calls.filter(([url]) => url === "/api/jobs/image-edit").map(([, options]) => JSON.parse(options?.body ?? ""));
    expect(requests).toHaveLength(2);
    expect(requests[0].sourceUploadId).not.toBe(requests[1].sourceUploadId);
    expect(requests[0].referenceUploadIds).toEqual(requests[1].referenceUploadIds);
    expect(requests[0]).toMatchObject({ modelKey: "krea-2-edit", faceSwap: true, steps: 8, sampleSolver: "euler", loras: [] });
    expect(requests[0].loraPresetId).toBeUndefined();
    expect(requests[0].maskUploadId).toBeUndefined();
  });

  it("retains remaining sources after a partial submission failure", async () => {
    const rendered = fillBatch();
    const original = fetchMock.getMockImplementation()!;
    let jobs = 0;
    fetchMock.mockImplementation(async (url, options) => url === "/api/jobs/image-edit" && ++jobs === 2
      ? new Response(JSON.stringify({ error: "Job queue is full." }), { status: 409 })
      : original(url, options));
    fireEvent.submit(rendered.container.querySelector("form")!);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("1 of 2 jobs started"));
    expect(screen.getByRole("button", { name: "Swap face" })).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });

  it("disables batching when no eligible checkpoint exists and keeps Fibo ordinary editing", () => {
    render(<ImageEditForm models={[model("fibo2-edit")]} assets={[]} characters={[]} defaultModel="fibo2-edit" promptEnhancerEnabled={false} />);
    expect(screen.getByRole("tab", { name: "Batch face swap" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: /Face swap/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit image" })).toBeVisible();
  });
});
