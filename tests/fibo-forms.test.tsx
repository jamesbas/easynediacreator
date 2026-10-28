// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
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
const dev = { key: "fibo2", logicalKey: "fibo2", displayName: "Fibo 2.0 Dev", availability: "available", controls, maxReferenceImages: 4, loraCatalog: { supported: true, loras: [] }, defaultLoras: [] };
const turbo = { ...dev, key: "fibo2-edit", logicalKey: "fibo2-edit", displayName: "Fibo 2.0 Edit Turbo", controls: { ...controls, steps: { ...controls.steps, defaultValue: 4 }, guidance: { ...controls.guidance, defaultValue: 1 } }, lockedGuidance: 1, capabilities: ["image-to-image"], maxReferenceImagesWithSource: 3 };

afterEach(cleanup);

describe("Fibo image form guidance", () => {
  it("starts Dev at 50 steps and CFG 5 without a default negative prompt that forbids requested lettering", () => {
    render(<ImageCreateForm models={[dev]} assets={[]} characters={[]} defaultModel={dev.key} promptEnhancerEnabled={false} />);
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toHaveValue(50);
    expect(screen.getByRole("spinbutton", { name: "Guidance (CFG)" })).toHaveValue(5);
    expect(screen.getByRole("textbox", { name: "Negative prompt" })).toHaveValue("");
    expect(screen.getByText(/Prefer a structured Fibo VGL JSON scene/)).toBeVisible();
    expect(screen.getByText(/Reuse settings retains the request only for this app session/)).toBeVisible();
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
