// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VideoCreateForm } from "@/components/forms/video-create-form";
import { videoCreateRequestSchema } from "@/lib/requests";
import { requiresVideoStartFrame } from "@/lib/wan-gp/video-inputs";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const ref2va = {
  key: "minimax_h3_ref2va_pruned_pdd",
  displayName: "MiniMax H3 Ref2VA",
  availability: "available",
  controls: {
    resolutions: [{ label: "832x480", value: "832x480" }],
    defaultResolution: "832x480",
    steps: { min: 1, max: 200, step: 1, defaultValue: 8 },
    duration: { min: 1, max: 20, step: 1, defaultValue: 15 },
    solvers: [],
    schedulers: [],
  },
  defaultSourceStrength: 1,
  supportsSourceStrength: true,
  supportsNegativePrompt: false,
  supportsStartFrame: true,
  requiresStartFrame: requiresVideoStartFrame({ modelType: "minimax_h3_ref2va_pruned_pdd", capabilities: ["image-to-video"] }),
  supportsEndFrame: true,
  maxReferenceImages: 8,
  loraCatalog: { supported: false, loras: [] },
  defaultLoras: [],
};
const imageToVideo = { ...ref2va, key: "wan_i2v", displayName: "Image-to-video", requiresStartFrame: true, maxReferenceImages: 0 };
const asset = { id: "00000000-0000-4000-8000-000000000001", filename: "reference.png", contentUrl: "/api/assets/reference/content" };

function renderForm(initialRequest?: ReturnType<typeof videoCreateRequestSchema.parse>) {
  return render(<VideoCreateForm models={[ref2va, imageToVideo]} assets={[asset]} defaultModel={ref2va.key} characters={[]} promptEnhancerEnabled={false} initialRequest={initialRequest} />);
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Video Creation optional frames", () => {
  it("submits only reference images and a prompt, without either frame", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ job: { id: "reference-only" } }) });
    vi.stubGlobal("fetch", fetchMock);
    renderForm();

    expect(screen.getByRole("group", { name: "Start image (optional)" })).not.toBeDisabled();
    expect(screen.getByRole("group", { name: "End image (optional)" })).not.toBeDisabled();
    expect(screen.getByText(/You can generate using only reference images below/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Video prompt"), { target: { value: "The reference subject walks on a beach" } });
    fireEvent.click(screen.getByText("Or use image outputs"));
    fireEvent.click(screen.getByRole("checkbox", { name: asset.filename }));
    const generate = screen.getByRole("button", { name: "Generate video" });
    expect(generate).toBeEnabled();
    fireEvent.click(generate);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/jobs/video-create");
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ modelKey: ref2va.key, referenceAssetIds: [asset.id] });
    for (const key of ["startUploadId", "startAssetId", "endUploadId", "endAssetId"]) expect(body).not.toHaveProperty(key);
  });

  it("lets saved start and end frames be removed before reference-only submission", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ job: { id: "cleared-frames" } }) });
    vi.stubGlobal("fetch", fetchMock);
    renderForm(videoCreateRequestSchema.parse({ modelKey: ref2va.key, prompt: "Reference-only motion", startAssetId: asset.id, endAssetId: asset.id }));

    fireEvent.click(screen.getByRole("button", { name: "Remove start image" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove end image" }));
    expect(screen.queryByAltText("Start image preview")).not.toBeInTheDocument();
    expect(screen.queryByAltText("End image preview")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate video" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Generate video" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("startAssetId");
    expect(body).not.toHaveProperty("endAssetId");
  });

  it("restores the start-frame requirement when switching to an image-to-video model", () => {
    renderForm();
    fireEvent.change(screen.getByLabelText("Video model"), { target: { value: imageToVideo.key } });
    expect(screen.getByRole("group", { name: "Start image *" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Generate video" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Start image from outputs"), { target: { value: asset.id } });
    expect(screen.getByRole("button", { name: "Generate video" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove start image" }));
    expect(screen.getByRole("button", { name: "Generate video" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Video model"), { target: { value: ref2va.key } });
    expect(screen.getByRole("button", { name: "Generate video" })).toBeEnabled();
  });
});
