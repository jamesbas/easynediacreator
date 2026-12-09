import { beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { addCharacterReference, characterReferenceRoot, createCharacter, listCharacters, removeCharacter } from "@/lib/characters/storage";
import { addLocationReference, createLocation, listLocations, locationReferenceRoot, removeLocation, removeLocationReference, resolveLocationReferencePaths, updateLocation } from "@/lib/locations/storage";
import { getAppPreferences } from "@/lib/runtime/app-preferences";
import { clearModelCache } from "@/lib/runtime/model-cache";
import { resetJobsForTests } from "@/lib/runtime/job-registry";
import { resetOutputsForTests } from "@/lib/runtime/output-registry";
import { resetUploadsForTests, storeImageUpload } from "@/lib/uploads/storage";
import { createImage } from "@/lib/services/image-create-service";
import { FakeWanGpClient } from "@/lib/wan-gp/fake-client";
import { setWanGpClientForTests } from "@/lib/wan-gp";

/**
 * The library of reusable locations and objects. Viewpoints are saved as a
 * list, so what matters is that a kept viewpoint keeps its images, a dropped one
 * takes its files with it, and the images reach WanGP after the characters'.
 */

async function png(colour: string) {
  return sharp({ create: { width: 48, height: 48, channels: 3, background: colour } }).png().toBuffer();
}

const exists = (file: string) => fs.stat(file).then(() => true, () => false);

describe("location library", () => {
  beforeEach(async () => {
    resetJobsForTests(); resetOutputsForTests(); resetUploadsForTests(); clearModelCache();
    setWanGpClientForTests(new FakeWanGpClient());
    for (const location of await listLocations()) await removeLocation(location.id);
    for (const character of await listCharacters()) await removeCharacter(character.id);
  });

  it("keeps a saved viewpoint's images across edits and deletes those of a removed viewpoint", async () => {
    const bedroom = await createLocation({ name: "Bedroom", description: "[DEBedr3f] The bedroom." });
    const [left, right] = [crypto.randomUUID(), crypto.randomUUID()];
    await updateLocation(bedroom.id, { viewpoints: [{ id: left, label: "Wide left", framing: "", detail: "" }, { id: right, label: "Wide right", framing: "", detail: "" }] });
    const leftImage = await addLocationReference(bedroom.id, await png("#223344"), left);
    const rightImage = await addLocationReference(bedroom.id, await png("#445566"), right);

    await updateLocation(bedroom.id, { viewpoints: [{ id: left, label: "Wide left", framing: "From the left foot corner.", detail: "" }] });
    const [saved] = (await getAppPreferences()).locations;
    expect(saved.viewpoints).toHaveLength(1);
    expect(saved.viewpoints[0]).toMatchObject({ id: left, framing: "From the left foot corner.", references: [{ id: leftImage.id }] });
    expect(await exists(path.join(locationReferenceRoot, `${leftImage.id}.png`))).toBe(true);
    expect(await exists(path.join(locationReferenceRoot, `${rightImage.id}.png`))).toBe(false);
  });

  it("refuses images for an unsaved viewpoint or beyond a viewpoint's limit, and duplicate viewpoint names", async () => {
    const bedroom = await createLocation({ name: "Bedroom" });
    await expect(addLocationReference(bedroom.id, await png("#111111"), crypto.randomUUID())).rejects.toThrow(/Save the location/);
    const view = crypto.randomUUID();
    await updateLocation(bedroom.id, { viewpoints: [{ id: view, label: "Close", framing: "", detail: "" }] });
    await addLocationReference(bedroom.id, await png("#121212"), view);
    await addLocationReference(bedroom.id, await png("#131313"), view);
    await expect(addLocationReference(bedroom.id, await png("#141414"), view)).rejects.toThrow(/at most 2/);
    await expect(updateLocation(bedroom.id, { viewpoints: [{ label: "Close", framing: "", detail: "" }, { label: "close", framing: "", detail: "" }] })).rejects.toThrow(/more than once/);
  });

  it("deletes a location with its shared and viewpoint files, and stops resolving them", async () => {
    const bedroom = await createLocation({ name: "Bedroom" });
    const view = crypto.randomUUID();
    await updateLocation(bedroom.id, { viewpoints: [{ id: view, label: "Wide", framing: "", detail: "" }] });
    const shared = await addLocationReference(bedroom.id, await png("#335577"));
    const viewImage = await addLocationReference(bedroom.id, await png("#557733"), view);
    await removeLocationReference(shared.id);
    expect(await exists(path.join(locationReferenceRoot, `${shared.id}.png`))).toBe(false);
    await removeLocation(bedroom.id);
    expect(await exists(path.join(locationReferenceRoot, `${viewImage.id}.png`))).toBe(false);
    await expect(resolveLocationReferencePaths([viewImage.id])).rejects.toThrow(/could not be found/);
  });

  it("sends location images after character images and ahead of ad-hoc uploads", async () => {
    const client = new FakeWanGpClient();
    setWanGpClientForTests(client);
    const keeper = await createCharacter({ name: "Keeper" });
    const keeperImage = await addCharacterReference(keeper.id, await png("#204060"));
    const bedroom = await createLocation({ name: "Bedroom" });
    const bedroomImage = await addLocationReference(bedroom.id, await png("#406020"));
    const upload = await storeImageUpload(await png("#605020"), { mime: "image/png", extension: "png", width: 48, height: 48 });

    await createImage({ prompt: "The keeper in the bedroom", negativePrompt: "blurry", modelKey: "qwen-image", count: 1, steps: 20, loras: [], advanced: {}, referenceUploadIds: [upload.id], locationReferenceIds: [bedroomImage.id], characterReferenceIds: [keeperImage.id] });

    const settings = client.getLastSubmissionForTests()?.settings as Record<string, unknown>;
    expect(settings.image_refs).toEqual([path.join(characterReferenceRoot, `${keeperImage.id}.png`), path.join(locationReferenceRoot, `${bedroomImage.id}.png`), upload.path]);
  });
});
