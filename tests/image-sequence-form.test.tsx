// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageCreateForm } from "@/components/forms/image-create-form";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const controls = { resolutions: [{ label: "1024x1024", value: "1024x1024" }], defaultResolution: "1024x1024", steps: { min: 1, max: 200, step: 1, defaultValue: 20 }, guidance: { min: 0, max: 30, step: 0.1, defaultValue: 4 }, solvers: [], schedulers: [] };
const qwen = { key: "qwen-image", logicalKey: "qwen-image", displayName: "Qwen Image", availability: "available", supportsNegativePrompt: true, controls, loraCatalog: { supported: true, loras: [] }, defaultLoras: [] };
const drafted = ["Frame one: coupe far away.", "Frame two: coupe midway.", "Frame three: coupe slowing.", "Frame four: coupe stopped."];

function renderForm(props: Partial<Parameters<typeof ImageCreateForm>[0]> = {}) {
  return render(<ImageCreateForm models={[qwen]} assets={[]} characters={[]} defaultModel="qwen-image" promptEnhancerEnabled sequenceLimit={10} maxQueuedJobs={20} {...props} />);
}

type Call = { url: string; body: Record<string, unknown> };
function stubApi(handlers: { draft?: () => Promise<Response>; batch?: () => Promise<Response> } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    if (url === "/api/prompt/image-sequence") return handlers.draft ? handlers.draft() : Response.json({ prompts: drafted, modelKey: "qwen-image", family: "qwen", model: "local-planner" });
    if (url === "/api/jobs/image-create-batch") return handlers.batch ? handlers.batch() : Response.json({ batchId: "batch-1", jobIds: ["a", "b", "c", "d"] }, { status: 202 });
    throw new Error(`Unexpected request ${url}`);
  }));
  return calls;
}

async function openSequenceAndDraft() {
  fireEvent.click(screen.getByRole("radio", { name: "Image sequence" }));
  fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "A dark blue coupe pulls up to a stop sign." } });
  fireEvent.click(screen.getByRole("button", { name: "Draft prompts" }));
  await screen.findByLabelText("Frame 4");
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); router.push.mockReset(); });

describe("Create Image sequence mode", () => {
  it("inserts several saved characters into the concept and switches on their linked LoRAs", async () => {
    const withLora = { ...qwen, loraCatalog: { supported: true, loras: ["chars/Tracey_768px.safetensors", "style.safetensors"] } };
    const characters = [
      { id: "c1", name: "Tracey", prompt: "[TRcy] A woman with honey-blonde hair.", gender: "female" as const, references: [], loras: [{ name: "Tracey_768px.safetensors", strength: 0.9 }] },
      { id: "c2", name: "Marcus", prompt: "A tall man in a navy coat.", gender: "male" as const, references: [], loras: [] },
    ];
    renderForm({ models: [withLora], characters });
    fireEvent.click(screen.getByRole("radio", { name: "Image sequence" }));
    fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "They meet at a cafe." } });
    for (const name of ["Tracey", "Marcus"]) {
      fireEvent.click(screen.getByRole("button", { name: "Insert character" }));
      fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(name) }));
    }
    expect(screen.getByLabelText("Concept")).toHaveValue("They meet at a cafe. [TRcy] A woman with honey-blonde hair. A tall man in a navy coat.");
    await waitFor(() => expect(screen.getByRole("combobox", { name: "LoRA 1" })).toHaveValue("chars/Tracey_768px.safetensors"));
    expect(screen.getByRole("spinbutton", { name: "chars/Tracey_768px.safetensors strength" })).toHaveValue(0.9);
    expect(screen.queryByRole("combobox", { name: "LoRA 2" })).toBeNull();
  });

  it("opens in Single image, even when reusing a job, and keeps shared settings when switching modes", () => {
    renderForm({ initialRequest: { prompt: "Reused", negativePrompt: "", modelKey: "qwen-image", count: 2, steps: 33, loras: [], advanced: {} } });
    expect(screen.getByRole("radio", { name: "Single image" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Image sequence" }));
    expect(screen.queryByLabelText("Outputs")).toBeNull();
    expect(screen.getByRole("spinbutton", { name: "Steps" })).toHaveValue(33);
    expect(screen.getByRole("combobox", { name: "Images in sequence" })).toHaveValue("4");
    fireEvent.click(screen.getByRole("radio", { name: "Single image" }));
    expect(screen.getByLabelText("Prompt", { exact: true })).toHaveValue("Reused");
  });

  it("drafts editable ordered prompts and approves the edited set with shared settings", async () => {
    const calls = stubApi();
    renderForm();
    await openSequenceAndDraft();
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ concept: "A dark blue coupe pulls up to a stop sign.", imageCount: 4, modelKey: "qwen-image" });
    expect(screen.getByRole("button", { name: "Generate 4 images" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Frame 3"), { target: { value: "Edited frame three." } });
    fireEvent.click(screen.getByRole("button", { name: "Move frame 4 up" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate 4 images" }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/jobs?batch=batch-1"));
    const approval = calls[1].body as { submissionId: string; prompts: string[]; settings: Record<string, unknown> };
    expect(approval.prompts).toEqual([drafted[0], drafted[1], drafted[3], "Edited frame three."]);
    expect(approval.submissionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(approval.settings).toMatchObject({ modelKey: "qwen-image", steps: 20, guidanceScale: 4, resolution: "1024x1024" });
    expect(approval.settings).not.toHaveProperty("count");
    expect(approval.settings).not.toHaveProperty("prompt");
  });

  it("reuses the submission ID after a lost reply, and issues a new one once the prompts change", async () => {
    let attempt = 0;
    const calls = stubApi({ batch: async () => { attempt += 1; if (attempt === 1) throw new TypeError("Failed to fetch"); return Response.json({ error: "Queue is full." }, { status: 409 }); } });
    renderForm();
    await openSequenceAndDraft();
    fireEvent.click(screen.getByRole("button", { name: "Generate 4 images" }));
    await screen.findByText("Failed to fetch");
    fireEvent.click(screen.getByRole("button", { name: "Generate 4 images" }));
    await screen.findByText("Queue is full.");
    expect(screen.getByLabelText("Frame 1")).toHaveValue(drafted[0]);
    fireEvent.change(screen.getByLabelText("Frame 1"), { target: { value: "Changed." } });
    fireEvent.click(screen.getByRole("button", { name: "Generate 4 images" }));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/jobs/image-create-batch")).toHaveLength(3));
    const ids = calls.filter((call) => call.url === "/api/jobs/image-create-batch").map((call) => call.body.submissionId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("marks the draft stale when the image count changes, but not when settings change", async () => {
    stubApi();
    renderForm();
    await openSequenceAndDraft();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Steps" }), { target: { value: "12" } });
    expect(screen.getByRole("button", { name: "Generate 4 images" })).toBeEnabled();
    fireEvent.change(screen.getByRole("combobox", { name: "Images in sequence" }), { target: { value: "5" } });
    expect(screen.getByText(/changed since this draft/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Generate 4 images" })).toBeDisabled();
  });

  it("ignores a draft that returns after its inputs changed", async () => {
    let respond!: (response: Response) => void;
    stubApi({ draft: () => new Promise<Response>((resolve) => { respond = resolve; }) });
    renderForm();
    fireEvent.click(screen.getByRole("radio", { name: "Image sequence" }));
    fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "First idea." } });
    fireEvent.click(screen.getByRole("button", { name: "Draft prompts" }));
    await waitFor(() => expect(respond).toBeTypeOf("function"));
    fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "Second idea." } });
    await act(async () => { respond(Response.json({ prompts: drafted, modelKey: "qwen-image", family: "qwen", model: "m" })); });
    await screen.findByText(/changed while drafting/);
    expect(screen.queryByLabelText("Frame 1")).toBeNull();
  });

  it("keeps edits and the last draft when drafting again is declined or fails", async () => {
    let fail = false;
    stubApi({ draft: async () => fail ? Response.json({ error: "LM Studio did not finish the draft in time." }, { status: 502 }) : Response.json({ prompts: drafted, model: "m" }) });
    renderForm();
    await openSequenceAndDraft();
    fireEvent.change(screen.getByLabelText("Frame 2"), { target: { value: "My edit." } });
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Draft again" }));
    expect(screen.getByLabelText("Frame 2")).toHaveValue("My edit.");
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "Draft again" }));
    await screen.findByText("LM Studio did not finish the draft in time.");
    expect(screen.getByLabelText("Frame 2")).toHaveValue("My edit.");
    expect(screen.getByLabelText("Concept")).toHaveValue("A dark blue coupe pulls up to a stop sign.");
  });

  it("explains when sequences are unavailable or drafting needs a prompt engine", () => {
    const { unmount } = renderForm({ sequenceLimit: 1, maxQueuedJobs: 1 });
    expect(screen.getByRole("radio", { name: "Image sequence" })).toBeDisabled();
    expect(screen.getByText(/Image sequence is unavailable: the job queue holds 1 job/)).toBeInTheDocument();
    unmount();
    renderForm({ promptEnhancerEnabled: false });
    fireEvent.click(screen.getByRole("radio", { name: "Image sequence" }));
    fireEvent.change(screen.getByLabelText("Concept"), { target: { value: "Idea." } });
    expect(screen.getByText(/Drafting prompts requires a prompt engine/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Draft prompts" })).toBeDisabled();
  });
});
