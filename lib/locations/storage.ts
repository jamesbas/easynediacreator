import fs from "node:fs/promises";
import path from "node:path";
import { config } from "@/lib/config";
import { MAX_LOCATIONS, MAX_LOCATION_REFERENCES, MAX_VIEWPOINT_REFERENCES, type LinkedLora, type LocationKind } from "@/lib/location-prompt";
import { characterReferenceSchema, getAppPreferences, locationSchema, setAppPreferences, type CharacterReference, type SavedLocation } from "@/lib/runtime/app-preferences";
import { assertPathInsideRoot } from "@/lib/security/path-policy";
import { validateImageBuffer } from "@/lib/uploads/validate-image";

/**
 * The library of reusable locations and objects, and their reference images.
 *
 * Like the character library, the index rides along in `app-preferences.json`
 * and the files sit in their own folder, named from a server-generated id and
 * the extension the decoder reported, never from anything the client sent.
 */
export const locationReferenceRoot = path.resolve(config.DATA_ROOT, "location-references");

export type ViewpointInput = { id?: string; label: string; framing: string; detail: string };
export type LocationUpdate = { name?: string; kind?: LocationKind; description?: string; loras?: LinkedLora[]; viewpoints?: ViewpointInput[] };

export function locationReferencePath(reference: Pick<CharacterReference, "id" | "extension">) {
  return path.join(locationReferenceRoot, `${reference.id}.${reference.extension}`);
}

export async function listLocations() {
  return (await getAppPreferences()).locations;
}

function referencesOf(location: SavedLocation) {
  return [...location.references, ...location.viewpoints.flatMap((viewpoint) => viewpoint.references)];
}

/** Every reference image across the library, shared and per-viewpoint, flattened for id lookups. */
export async function listLocationReferences() {
  return (await listLocations()).flatMap(referencesOf);
}

async function removeFiles(references: CharacterReference[]) {
  for (const reference of references) await fs.rm(locationReferencePath(reference), { force: true });
}

export async function createLocation(input: { name: string; kind?: LocationKind; description?: string }) {
  const existing = await listLocations();
  if (existing.length >= MAX_LOCATIONS) throw new Error(`Keep at most ${MAX_LOCATIONS} locations and objects.`);
  const location = locationSchema.parse({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), name: input.name, kind: input.kind ?? "location", description: input.description ?? "" });
  await setAppPreferences({ locations: [...existing, location] });
  return location;
}

/**
 * Saves the editable fields. Viewpoints are replaced as a list: one whose id is
 * already saved keeps its reference images, a new one keeps the id the browser
 * gave it, and the images of any viewpoint left out are deleted with it.
 */
export async function updateLocation(id: string, input: LocationUpdate) {
  const existing = await listLocations();
  const current = existing.find((candidate) => candidate.id === id);
  if (!current) throw new Error("Location was not found.");
  const { viewpoints: viewpointInput, ...fields } = input;
  const used = new Set<string>();
  const viewpoints = viewpointInput?.map((viewpoint) => {
    const viewpointId = viewpoint.id && !used.has(viewpoint.id) ? viewpoint.id : crypto.randomUUID();
    used.add(viewpointId);
    const saved = current.viewpoints.find((candidate) => candidate.id === viewpointId);
    return { id: viewpointId, label: viewpoint.label, framing: viewpoint.framing, detail: viewpoint.detail, references: saved?.references ?? [] };
  }) ?? current.viewpoints;
  const updated = locationSchema.parse({ ...current, ...fields, viewpoints });
  await setAppPreferences({ locations: existing.map((candidate) => (candidate.id === id ? updated : candidate)) });
  const kept = new Set(referencesOf(updated).map((reference) => reference.id));
  await removeFiles(referencesOf(current).filter((reference) => !kept.has(reference.id)));
  return updated;
}

export async function removeLocation(id: string) {
  const existing = await listLocations();
  const location = existing.find((candidate) => candidate.id === id);
  if (!location) throw new Error("Location was not found.");
  const locations = existing.filter((candidate) => candidate.id !== id);
  await setAppPreferences({ locations });
  await removeFiles(referencesOf(location));
  return locations;
}

/** Adds a shared image, or one shown only with `viewpointId` once that viewpoint has been saved. */
export async function addLocationReference(locationId: string, buffer: Buffer, viewpointId?: string) {
  const existing = await listLocations();
  const location = existing.find((candidate) => candidate.id === locationId);
  if (!location) throw new Error("Location was not found.");
  const viewpoint = viewpointId ? location.viewpoints.find((candidate) => candidate.id === viewpointId) : undefined;
  if (viewpointId && !viewpoint) throw new Error("Save the location before adding images to a new viewpoint.");
  if (viewpoint && viewpoint.references.length >= MAX_VIEWPOINT_REFERENCES) throw new Error(`Keep at most ${MAX_VIEWPOINT_REFERENCES} reference images per viewpoint.`);
  if (!viewpoint && location.references.length >= MAX_LOCATION_REFERENCES) throw new Error(`Keep at most ${MAX_LOCATION_REFERENCES} shared reference images per location.`);
  const metadata = await validateImageBuffer(buffer);
  const reference = characterReferenceSchema.parse({ id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...metadata });
  await fs.mkdir(locationReferenceRoot, { recursive: true });
  await fs.writeFile(locationReferencePath(reference), buffer, { flag: "wx" });
  const updated = viewpoint
    ? { ...location, viewpoints: location.viewpoints.map((candidate) => (candidate.id === viewpoint.id ? { ...candidate, references: [...candidate.references, reference] } : candidate)) }
    : { ...location, references: [...location.references, reference] };
  await setAppPreferences({ locations: existing.map((candidate) => (candidate.id === locationId ? updated : candidate)) });
  return reference;
}

export async function removeLocationReference(id: string) {
  const existing = await listLocations();
  const reference = existing.flatMap(referencesOf).find((candidate) => candidate.id === id);
  if (!reference) throw new Error("Location reference image was not found.");
  const without = (references: CharacterReference[]) => references.filter((candidate) => candidate.id !== id);
  const locations = existing.map((location) => ({ ...location, references: without(location.references), viewpoints: location.viewpoints.map((viewpoint) => ({ ...viewpoint, references: without(viewpoint.references) })) }));
  await setAppPreferences({ locations });
  await fs.rm(locationReferencePath(reference), { force: true });
  return locations;
}

/** Absolute paths for the selected reference images, in the order they were requested. */
export async function resolveLocationReferencePaths(ids: string[]) {
  if (!ids.length) return [];
  const references = await listLocationReferences();
  return ids.map((id) => {
    const reference = references.find((candidate) => candidate.id === id);
    if (!reference) throw new Error("A location reference image could not be found.");
    return assertPathInsideRoot(locationReferencePath(reference), locationReferenceRoot);
  });
}
