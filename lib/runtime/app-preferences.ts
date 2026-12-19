import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { CHARACTER_GENDERS, DEFAULT_CHARACTER_NAME, DEFAULT_CHARACTER_PROMPT, LEGACY_CHARACTER_ID, MAX_CHARACTERS, MAX_CHARACTER_NAME_LENGTH, MAX_CHARACTER_REFERENCES } from "@/lib/character-prompt";
import { config } from "@/lib/config";
import { LOCATION_KINDS, MAX_LINKED_LORAS, MAX_LOCATIONS, MAX_LOCATION_DESCRIPTION_LENGTH, MAX_LOCATION_NAME_LENGTH, MAX_LOCATION_REFERENCES, MAX_LOCATION_VIEWPOINTS, MAX_VIEWPOINT_LABEL_LENGTH, MAX_VIEWPOINT_REFERENCES, MAX_VIEWPOINT_TEXT_LENGTH, type LocationSummary } from "@/lib/location-prompt";
import { PROMPT_ENHANCER_ENGINES, WANGP_ENGINE_NAME } from "@/lib/prompt-enhancer/engines";
import { loraSelectionSchema } from "@/lib/requests";

export const characterPromptSchema = z.string().max(4000, "Character prompt must be 4,000 characters or fewer.");
export const characterNameSchema = z.string().trim().min(1, "Give the character a name.").max(MAX_CHARACTER_NAME_LENGTH, `Character name must be ${MAX_CHARACTER_NAME_LENGTH} characters or fewer.`);
export const characterGenderSchema = z.enum(CHARACTER_GENDERS);

/** Default LoRAs are keyed by `${workflowType}:${modelKey}`, the same key the model selections use. */
export const MAX_DEFAULT_LORAS = 8;
export const defaultLoraSelectionKeySchema = z.string().min(1).max(100);
export const defaultLorasSchema = z.record(defaultLoraSelectionKeySchema, z.array(loraSelectionSchema).max(MAX_DEFAULT_LORAS));
export const lmStudioModelSchema = z.string().trim().max(500, "Model id must be 500 characters or fewer.");
export const promptEnhancerEngineSchema = z.enum(PROMPT_ENHANCER_ENGINES);
export const wangpLlmEngineSchema = z.string().trim().regex(WANGP_ENGINE_NAME, "Choose a WanGP engine name such as qwen4_35b_a3b.").max(100);
/** LoRAs a saved character or location offers to switch on when it is inserted into a prompt. */
export const linkedLorasSchema = z.array(loraSelectionSchema).max(MAX_LINKED_LORAS, `Link at most ${MAX_LINKED_LORAS} LoRAs.`);

export const characterReferenceSchema = z.object({
  id: z.string().uuid(),
  extension: z.enum(["jpg", "png", "webp"]),
  mime: z.string().min(1).max(100),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  createdAt: z.string(),
});
export const characterSchema = z.object({
  id: z.string().uuid(),
  name: characterNameSchema,
  prompt: characterPromptSchema.default(""),
  gender: characterGenderSchema.default("female"),
  references: z.array(characterReferenceSchema).max(MAX_CHARACTER_REFERENCES).default([]),
  loras: linkedLorasSchema.default([]),
  createdAt: z.string(),
});

export const locationNameSchema = z.string().trim().min(1, "Give the location a name.").max(MAX_LOCATION_NAME_LENGTH, `Location name must be ${MAX_LOCATION_NAME_LENGTH} characters or fewer.`);
export const locationDescriptionSchema = z.string().max(MAX_LOCATION_DESCRIPTION_LENGTH, `Description must be ${MAX_LOCATION_DESCRIPTION_LENGTH.toLocaleString()} characters or fewer.`);
export const locationKindSchema = z.enum(LOCATION_KINDS);
export const viewpointLabelSchema = z.string().trim().min(1, "Give every viewpoint a name.").max(MAX_VIEWPOINT_LABEL_LENGTH, `Viewpoint names must be ${MAX_VIEWPOINT_LABEL_LENGTH} characters or fewer.`);
export const viewpointTextSchema = z.string().max(MAX_VIEWPOINT_TEXT_LENGTH, `Viewpoint text must be ${MAX_VIEWPOINT_TEXT_LENGTH.toLocaleString()} characters or fewer.`);

function uniqueLabels(viewpoints: { label: string }[], context: z.RefinementCtx) {
  const seen = new Set<string>();
  viewpoints.forEach((viewpoint, index) => {
    const key = viewpoint.label.toLocaleLowerCase();
    if (seen.has(key)) context.addIssue({ code: "custom", path: [index, "label"], message: `Viewpoint '${viewpoint.label}' is listed more than once.` });
    seen.add(key);
  });
}

/** The editable part of a viewpoint; its reference images are managed separately. */
export const viewpointInputSchema = z.object({ id: z.string().uuid().optional(), label: viewpointLabelSchema, framing: viewpointTextSchema.default(""), detail: viewpointTextSchema.default("") });
export const viewpointInputsSchema = z.array(viewpointInputSchema).max(MAX_LOCATION_VIEWPOINTS, `Keep at most ${MAX_LOCATION_VIEWPOINTS} viewpoints.`).superRefine(uniqueLabels);

export const locationViewpointSchema = viewpointInputSchema.extend({
  id: z.string().uuid(),
  references: z.array(characterReferenceSchema).max(MAX_VIEWPOINT_REFERENCES).default([]),
});
export const locationSchema = z.object({
  id: z.string().uuid(),
  kind: locationKindSchema.default("location"),
  name: locationNameSchema,
  description: locationDescriptionSchema.default(""),
  viewpoints: z.array(locationViewpointSchema).max(MAX_LOCATION_VIEWPOINTS).default([]).superRefine(uniqueLabels),
  references: z.array(characterReferenceSchema).max(MAX_LOCATION_REFERENCES).default([]),
  loras: linkedLorasSchema.default([]),
  createdAt: z.string(),
});

function seedCharacter() {
  return [{ id: LEGACY_CHARACTER_ID, name: DEFAULT_CHARACTER_NAME, prompt: DEFAULT_CHARACTER_PROMPT, gender: "female" as const, references: [], loras: [], createdAt: new Date(0).toISOString() }];
}

/** Folds the single `characterPrompt`/`characterReferences` pair written before the character library into the first character. */
function migrateLegacyCharacter(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { characterPrompt, characterReferences, ...rest } = value as Record<string, unknown>;
  if (rest.characters !== undefined || (characterPrompt === undefined && characterReferences === undefined)) return rest;
  return { ...rest, characters: [{ id: LEGACY_CHARACTER_ID, name: DEFAULT_CHARACTER_NAME, prompt: characterPrompt ?? DEFAULT_CHARACTER_PROMPT, gender: "female", references: characterReferences ?? [], createdAt: new Date(0).toISOString() }] };
}

export const appPreferencesSchema = z.preprocess(migrateLegacyCharacter, z.object({
  characters: z.array(characterSchema).max(MAX_CHARACTERS).default(seedCharacter),
  locations: z.array(locationSchema).max(MAX_LOCATIONS).default([]),
  defaultLoras: defaultLorasSchema.default({}),
  /**
   * The LM Studio model chosen in Settings. Absent until someone chooses, so
   * `LM_STUDIO_MODEL` still applies; empty means "whatever LM Studio has loaded".
   */
  lmStudioModel: lmStudioModelSchema.optional(),
  /** The prompt engine chosen in Settings; absent until someone chooses, so `PROMPT_ENHANCER_ENGINE` applies. */
  promptEnhancerEngine: promptEnhancerEngineSchema.optional(),
  /** The WanGP engine chosen in Settings; absent until someone chooses, so `WANGP_LLM_ENGINE` applies. */
  wangpLlmEngine: wangpLlmEngineSchema.optional(),
}));

export type CharacterReference = z.infer<typeof characterReferenceSchema>;
export type Character = z.infer<typeof characterSchema>;
export type SavedLocation = z.infer<typeof locationSchema>;
export type AppPreferences = z.infer<typeof appPreferencesSchema>;
const preferencesPath = path.join(config.DATA_ROOT, "app-preferences.json");

/** Drops the on-disk bookkeeping that client components have no use for. */
export function characterSummaries(characters: Character[]) {
  return characters.map((character) => ({ id: character.id, name: character.name, prompt: character.prompt, gender: character.gender, references: character.references.map((reference) => ({ id: reference.id, width: reference.width, height: reference.height })), loras: character.loras }));
}

export function locationSummaries(locations: SavedLocation[]): LocationSummary[] {
  const summary = (reference: CharacterReference) => ({ id: reference.id, width: reference.width, height: reference.height });
  return locations.map((location) => ({
    id: location.id,
    kind: location.kind,
    name: location.name,
    description: location.description,
    viewpoints: location.viewpoints.map((viewpoint) => ({ id: viewpoint.id, label: viewpoint.label, framing: viewpoint.framing, detail: viewpoint.detail, references: viewpoint.references.map(summary) })),
    references: location.references.map(summary),
    loras: location.loras,
  }));
}

export async function getAppPreferences(): Promise<AppPreferences> {
  try {
    return appPreferencesSchema.parse(JSON.parse(await fs.readFile(preferencesPath, "utf8")));
  } catch {
    return appPreferencesSchema.parse({});
  }
}

/** For the hand-off before every render, which must not yield when no language model is in play. */
export function getAppPreferencesSync(): AppPreferences {
  try {
    return appPreferencesSchema.parse(JSON.parse(readFileSync(preferencesPath, "utf8")));
  } catch {
    return appPreferencesSchema.parse({});
  }
}

/** Merges over what is stored, so saving one field cannot blank out the others. */
export async function setAppPreferences(input: Partial<AppPreferences>) {
  const preferences = appPreferencesSchema.parse({ ...await getAppPreferences(), ...input });
  await fs.mkdir(path.dirname(preferencesPath), { recursive: true });
  const temporaryPath = `${preferencesPath}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(preferences, null, 2)}\n`, "utf8");
  await fs.rename(temporaryPath, preferencesPath);
  return preferences;
}