import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { KREA_FACE_SWAP_PROMPT } from "@/lib/face-swap-preset";
import { imageEditRequestSchema } from "@/lib/requests";

test("reviews independent manual and automatic masks in a Krea face-swap batch", async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/jobs/image-edit", async (route) => {
    const request = route.request().postDataJSON();
    requests.push(request);
    const parsed = imageEditRequestSchema.safeParse(request);
    await route.fulfill({ status: parsed.success ? 202 : 400, contentType: "application/json", body: JSON.stringify(parsed.success ? { job: { id: crypto.randomUUID() } } : { error: parsed.error.issues[0]?.message }) });
  });

  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#123456" } }).png().toBuffer();
  await page.goto("/edit-image");
  await page.getByRole("tab", { name: "Batch face swap" }).click();
  await page.getByRole("combobox", { name: "Model", exact: true }).selectOption("krea-2-edit");
  await expect(page.getByLabel("Edit prompt")).toHaveValue(KREA_FACE_SWAP_PROMPT);
  await expect(page.getByRole("option", { name: /Krea 2 RAW Identity/ })).toHaveJSProperty("disabled", true);
  const files = page.locator('input[type="file"]');
  await files.nth(0).setInputFiles([{ name: "one.png", mimeType: "image/png", buffer: png }, { name: "two.png", mimeType: "image/png", buffer: png }]);
  await files.nth(1).setInputFiles({ name: "identity.png", mimeType: "image/png", buffer: png });

  await page.getByRole("button", { name: /^Edit mask for Source 1/ }).click();
  const dialog = page.getByRole("dialog", { name: "Mask the face to replace" });
  const drawing = page.getByLabel("Face mask drawing canvas");
  await expect(drawing).toBeVisible();
  const bounds = await drawing.boundingBox();
  expect(bounds).not.toBeNull();
  await dialog.getByRole("combobox", { name: "Zoom" }).selectOption("200");
  expect((await drawing.boundingBox())!.width).toBeGreaterThan(bounds!.width * 1.9);
  await dialog.getByRole("combobox", { name: "Zoom" }).selectOption("100");
  await page.mouse.click(bounds!.x + bounds!.width * 0.5, bounds!.y + bounds!.height * 0.25);
  await dialog.getByRole("button", { name: "Erase", exact: true }).click();
  await page.mouse.click(bounds!.x + bounds!.width * 0.5, bounds!.y + bounds!.height * 0.25);
  await dialog.getByRole("button", { name: "Undo", exact: true }).click();
  await dialog.getByRole("button", { name: "Clear", exact: true }).click();
  await dialog.getByRole("button", { name: "Save mask" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Paint an area to replace before saving.");
  await dialog.getByRole("button", { name: "Undo", exact: true }).click();
  await dialog.getByRole("button", { name: "Save mask" }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText("Mask saved", { exact: true })).toHaveCount(1);

  await expect(page.getByText(/illustrative fixture masks/)).toBeVisible();
  await page.getByRole("button", { name: /^Suggest mask for Source 2/ }).click();
  await expect(dialog.getByText(/Review this automatic suggestion/)).toBeVisible();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByText("Mask saved", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: /^Suggest mask for Source 2/ }).click();
  await expect(dialog.getByText(/Review this automatic suggestion/)).toBeVisible();
  await dialog.getByRole("button", { name: "Save mask" }).click();
  await expect(page.getByText("Mask saved", { exact: true })).toHaveCount(2);

  await page.getByRole("button", { name: "Start 2 face swaps" }).click();
  await expect(page).toHaveURL(/\/jobs/);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({ modelKey: "krea-2-edit", faceSwap: true, loras: [], steps: 8 });
  expect(requests[0].sourceUploadId).not.toBe(requests[1].sourceUploadId);
  expect(requests[0].maskUploadId).not.toBe(requests[1].maskUploadId);
  expect(requests[0].referenceUploadIds).toEqual(requests[1].referenceUploadIds);
  for (const request of requests) {
    const maskResponse = await page.request.get(`/api/uploads/${request.maskUploadId}/content`);
    expect(maskResponse.ok()).toBe(true);
    const { data, info } = await sharp(await maskResponse.body()).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 64, height: 48 });
    expect(data.some((value) => value > 0)).toBe(true);
    expect(data.some((value) => value === 0)).toBe(true);
  }
});

test("submits six masked Qwen face swaps through the real job endpoint with form settings intact", async ({ page }) => {
  const responses: Array<import("@playwright/test").Response> = [];
  page.on("response", (response) => {
    if (response.request().method() === "POST" && response.url().endsWith("/api/jobs/image-edit")) responses.push(response);
  });
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#123456" } }).png().toBuffer();
  await page.goto("/edit-image");
  await page.getByRole("tab", { name: "Batch face swap" }).click();
  await page.getByRole("combobox", { name: "Model", exact: true }).selectOption("qwen-image-edit");
  await page.getByLabel("Negative prompt").fill("avoid blur");
  await page.getByRole("combobox", { name: "Resolution", exact: true }).selectOption("1344x768");
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByLabel("Seed", { exact: true }).fill("12345");
  const files = page.locator('input[type="file"]');
  await files.nth(0).setInputFiles(Array.from({ length: 6 }, (_, index) => ({ name: `source-${index}.png`, mimeType: "image/png", buffer: png })));
  await files.nth(1).setInputFiles({ name: "identity.png", mimeType: "image/png", buffer: png });
  for (let index = 1; index <= 6; index++) {
    await page.getByRole("button", { name: new RegExp(`^Edit mask for Source ${index}:`) }).click();
    const drawing = page.getByLabel("Face mask drawing canvas");
    await expect(drawing).toBeVisible();
    const bounds = await drawing.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.click(bounds!.x + bounds!.width * 0.5, bounds!.y + bounds!.height * 0.25);
    await page.getByRole("dialog").getByRole("button", { name: "Save mask", exact: true }).click();
  }
  await expect(page.getByText("Mask saved", { exact: true })).toHaveCount(6);
  await page.getByRole("button", { name: "Start 6 face swaps" }).click();
  await expect(page).toHaveURL(/\/jobs/);
  expect(responses).toHaveLength(6);
  const masks = new Set<string>();
  const sources = new Set<string>();
  for (const response of responses) {
    expect(response.status()).toBe(202);
    const { job } = await response.json();
    expect(job.requestSnapshot.request).toMatchObject({ modelKey: "qwen-image-edit", faceSwap: true, negativePrompt: "avoid blur", resolution: "1344x768", seed: 12345 });
    sources.add(job.requestSnapshot.request.sourceUploadId);
    masks.add(job.requestSnapshot.request.maskUploadId);
  }
  expect(sources.size).toBe(6);
  expect(masks.size).toBe(6);
});

test.describe("mobile face masks", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("paints a single Qwen face-swap mask with touch input", async ({ page }) => {
    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#123456" } }).png().toBuffer();
    await page.goto("/edit-image");
    await page.getByRole("switch", { name: /Face swap/ }).check();
    await page.locator('input[type="file"]').nth(0).setInputFiles({ name: "touch-source.png", mimeType: "image/png", buffer: png });
    await page.getByRole("button", { name: /^Edit mask for Source 1/ }).click();
    const drawing = page.getByLabel("Face mask drawing canvas");
    await expect(drawing).toBeVisible();
    const bounds = await drawing.boundingBox();
    await page.touchscreen.tap(bounds!.x + bounds!.width * 0.5, bounds!.y + bounds!.height * 0.25);
    await page.getByRole("dialog").getByRole("button", { name: "Save mask" }).click();
    await expect(page.getByText("Mask saved", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
