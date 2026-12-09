// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageCreateForm } from "@/components/forms/image-create-form";
import { ImageEditForm } from "@/components/forms/image-edit-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const controls = {
  resolutions: [{ label: "1024x1024", value: "1024x1024" }],
  defaultResolution: "1024x1024",
  steps: { min: 1, max: 200, step: 1, defaultValue: 50 },
  guidance: { min: 0, max: 30, step: 0.1, defaultValue: 5 },
  solvers: [],
  schedulers: [],
};
const dev = { key: "fibo2", logicalKey: "fibo2", displayName: "Fibo 2.0 Dev", availability: "available", supportsNegativePrompt: true, controls, maxReferenceImages: 4, loraCatalog: { supported: true, loras: [] }, defaultLoras: [] };
const turbo = { ...dev, key: "fibo2-edit", logicalKey: "fibo2-edit", displayName: "Fibo 2.0 Edit Turbo", supportsNegativePrompt: false, controls: { ...controls, steps: { ...controls.steps, defaultValue: 4 }, guidance: { ...controls.guidance, defaultValue: 1 } }, lockedGuidance: 1, capabilities: ["image-to-image"], maxReferenceImagesWithSource: 3 };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Image form guidance", () => {
  it("starts Dev at 50 steps and CFG 5 without a default negative prompt that forbids requested lettering", () => {
    render(<ImageCreateForm models={[dev]} assets={[]} characters={[]} defaultModel={dev.key} promptEnhancerEnabled={false} sequenceLimit={10} maxQueuedJobs={20} />);
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toHaveValue(50);
    expect(screen.getByRole("spinbutton", { name: "Guidance (CFG)" })).toHaveValue(5);
    expect(screen.getByRole("textbox", { name: "Negative prompt" })).toHaveValue("");
    expect(screen.getByText(/Prefer a structured Fibo VGL JSON scene/)).toBeVisible();
    expect(screen.getByText(/Reuse settings retains the request only for this app session/)).toBeVisible();
  });

  describe("Klein negative-prompt form capabilities", () => {
    const standard = { ...dev, key: "flux-klein-9b", logicalKey: "flux-klein-9b", displayName: "Flux 2 Klein 9B" };
    const kv = { ...standard, key: "flux-klein-9b::flux2_klein_9b_kv", displayName: "Flux 2 Klein 9B KV", supportsNegativePrompt: false, capabilities: ["text-to-image"], maxReferenceImagesWithSource: 3 };

    it("disables unsupported Create negatives, preserves them when switching back, and submits an empty negative for KV", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ job: { id: "test-job" } })));
      vi.stubGlobal("fetch", fetchMock);
      const rendered = render(<ImageCreateForm models={[standard, kv]} assets={[]} characters={[]} defaultModel={standard.key} promptEnhancerEnabled={false} sequenceLimit={10} maxQueuedJobs={20} />);
      fireEvent.change(screen.getByLabelText("Negative prompt"), { target: { value: "avoid blur" } });
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: kv.key } });
      expect(screen.getByLabelText("Negative prompt")).toBeDisabled();
      expect(screen.getByText("This model does not support negative prompts.")).toBeVisible();
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: standard.key } });
      expect(screen.getByLabelText("Negative prompt")).toBeEnabled();
      expect(screen.getByLabelText("Negative prompt")).toHaveValue("avoid blur");
      fireEvent.change(screen.getByRole("combobox", { name: "Model" }), { target: { value: kv.key } });
      fireEvent.change(screen.getByLabelText("Prompt"), { target: { value: "A blue ceramic mug" } });
      fireEvent.submit(rendered.container.querySelector("form")!);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ modelKey: kv.key, negativePrompt: "" });
    });

    it("disables reused Edit negatives and submits an empty negative for KV", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ job: { id: "test-job" } })));
      vi.stubGlobal("fetch", fetchMock);
      const rendered = render(<ImageEditForm models={[kv]} assets={[]} characters={[]} defaultModel={kv.key} promptEnhancerEnabled={false} initialRequest={{ prompt: "A blue ceramic mug", negativePrompt: "avoid blur", modelKey: kv.key, steps: 4, faceSwap: false, sharpenUnblur: false, loras: [], advanced: {} }} />);
      expect(screen.getByLabelText("Negative prompt")).toBeDisabled();
      expect(screen.getByText("This model does not support negative prompts.")).toBeVisible();
      fireEvent.submit(rendered.container.querySelector("form")!);
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ modelKey: kv.key, negativePrompt: "" });
    });
  });

  it("starts Turbo at four steps, locks CFG, disables negatives, and requires a source", () => {
    render(<ImageEditForm models={[turbo]} assets={[]} characters={[]} defaultModel={turbo.key} promptEnhancerEnabled={false} />);
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toHaveValue(4);
    expect(screen.getByRole("spinbutton", { name: "Guidance (CFG)" })).toHaveValue(1);
    expect(screen.getByRole("spinbutton", { name: "Guidance (CFG)" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /Negative prompt/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit image" })).toBeDisabled();
    expect(screen.getByText(/Use a concise, local edit/)).toBeVisible();
  });
});
