import { z } from "zod";
import { CHARACTER_GENDERS } from "@/lib/character-prompt";
import { logicalModelKey } from "@/lib/model-keys";
import { normalizeWanGpPrompt } from "@/lib/wan-gp/prompt";
import { isSafeRelativeLoraIdentifier } from "@/lib/wan-gp/schemas";

export const DEFAULT_NEGATIVE_PROMPT = "blurry, low resolution, pixelated, compression artifacts, deformed anatomy, distorted face, malformed hands, extra limbs, extra fingers, missing fingers, fused fingers, warped proportions, duplicate subjects, text, watermark, logo";

export const loraSelectionSchema = z.object({
  name: z.string().trim().min(1).max(255).refine(isSafeRelativeLoraIdentifier, "LoRA must be an available relative identifier."),
  strength: z.number().finite().min(-10).max(10).default(1),
});

const baseGenerationSchema = z.object({
  prompt: z.string().trim().min(1, "Enter a prompt.").max(4000).transform(normalizeWanGpPrompt),
  negativePrompt: z.string().trim().max(4000).default(DEFAULT_NEGATIVE_PROMPT),
  modelKey: z.string().min(1),
  resolution: z.string().regex(/^\d{2,5}x\d{2,5}$/).optional(),
  seed: z.number().int().min(0).max(2_147_483_647).optional(),
  sampleSolver: z.string().trim().min(1).max(100).optional(),
  scheduler: z.string().trim().min(1).max(100).optional(),
  loraPresetId: z.string().trim().min(1).max(100).optional(),
  loras: z.array(loraSelectionSchema).max(8).default([]).superRefine((loras, context) => {
    const seen = new Set<string>();
    loras.forEach((lora, index) => {
      const key = lora.name.toLocaleLowerCase();
      if (seen.has(key)) context.addIssue({ code: "custom", path: [index, "name"], message: `LoRA '${lora.name}' was selected more than once.` });
      seen.add(key);
    });
  }),
  advanced: z.record(z.string(), z.unknown()).default({}),
});

const referenceSelectionFields = {
  referenceUploadIds: z.array(z.string().uuid()).max(8).optional(),
  referenceAssetIds: z.array(z.string().uuid()).max(8).optional(),
  /** Saved character reference images, opted into per generation and drawn from one or more characters. */
  characterReferenceIds: z.array(z.string().uuid()).max(8).optional(),
  /** Saved location and object reference images: a location's shared images plus those of the chosen viewpoint. */
  locationReferenceIds: z.array(z.string().uuid()).max(8).optional(),
};

export type ReferenceSelection = { referenceUploadIds?: string[]; referenceAssetIds?: string[]; characterReferenceIds?: string[]; locationReferenceIds?: string[] };

export function countReferences(value: ReferenceSelection) {
  return (value.referenceUploadIds?.length ?? 0) + (value.referenceAssetIds?.length ?? 0) + (value.characterReferenceIds?.length ?? 0) + (value.locationReferenceIds?.length ?? 0);
}

export const imageCreateRequestSchema = baseGenerationSchema.extend({
  ...referenceSelectionFields,
  aspectRatio: z.string().max(20).optional(),
  count: z.number().int().min(1).max(4).default(1),
  steps: z.number().int().min(1).max(1000).default(20),
  guidanceScale: z.number().finite().min(0).max(100).optional(),
}).superRefine((value, context) => {
  if (countReferences(value) > 8) context.addIssue({ code: "custom", path: ["referenceUploadIds"], message: "Choose no more than 8 reference images." });
});

export type ImageCreateRequest = z.infer<typeof imageCreateRequestSchema>;

export const imageEditRequestSchema = baseGenerationSchema.extend({
  ...referenceSelectionFields,
  sourceUploadId: z.string().uuid().optional(),
  sourceAssetId: z.string().uuid().optional(),
  maskUploadId: z.string().uuid().optional(),
  faceSwap: z.boolean().default(false),
  /** Picks the subject noun in the face-swap prompt; taken from the saved character when one is chosen. */
  faceSwapGender: z.enum(CHARACTER_GENDERS).optional(),
  sharpenUnblur: z.boolean().default(false),
  steps: z.number().int().min(1).max(200).default(20),
  guidanceScale: z.number().finite().min(0).max(100).optional(),
}).superRefine((value, context) => {
  // A missing source is allowed: edit checkpoints that advertise text-to-image
  // render from the prompt alone, and the service rejects the ones that cannot.
  if (value.sourceUploadId && value.sourceAssetId) context.addIssue({ code: "custom", message: "Choose only one source image." });
  const hasSource = Boolean(value.sourceUploadId ?? value.sourceAssetId);
  if (!hasSource && value.faceSwap) context.addIssue({ code: "custom", path: ["faceSwap"], message: "Face swap requires a source image." });
  if (value.maskUploadId && (!hasSource || !value.faceSwap)) context.addIssue({ code: "custom", path: ["maskUploadId"], message: "A face-swap mask requires a source image and Face swap enabled." });
  if (!hasSource && value.sharpenUnblur) context.addIssue({ code: "custom", path: ["sharpenUnblur"], message: "Sharpen and Unblur requires a source image." });
  const referenceCount = countReferences(value);
  if (referenceCount > 8) context.addIssue({ code: "custom", path: ["referenceUploadIds"], message: "Choose no more than 8 reference images." });
  if (value.faceSwap && !["qwen-image-edit", "krea-2-edit"].includes(logicalModelKey(value.modelKey))) context.addIssue({ code: "custom", path: ["modelKey"], message: "Face swap requires Qwen 2511 Edit or Krea Turbo Identity Edit v2." });
  if (value.faceSwap && referenceCount !== 1) context.addIssue({ code: "custom", path: ["referenceUploadIds"], message: "Face swap requires exactly one reference image." });
  if (value.faceSwap && value.loras.length) context.addIssue({ code: "custom", path: ["loras"], message: "Face swap manages its required LoRAs automatically." });
  if (value.faceSwap && value.loraPresetId) context.addIssue({ code: "custom", path: ["loraPresetId"], message: "Face swap cannot be combined with an acceleration preset." });
  if (value.sharpenUnblur && logicalModelKey(value.modelKey) !== "qwen-image-edit") context.addIssue({ code: "custom", path: ["modelKey"], message: "Sharpen and Unblur requires Qwen Image Edit." });
  if (value.sharpenUnblur && value.faceSwap) context.addIssue({ code: "custom", path: ["sharpenUnblur"], message: "Choose either Face Swap or Sharpen and Unblur, not both." });
  if (value.sharpenUnblur && value.loras.length) context.addIssue({ code: "custom", path: ["loras"], message: "Sharpen and Unblur cannot be combined with other LoRAs." });
  if (value.sharpenUnblur && value.loraPresetId) context.addIssue({ code: "custom", path: ["loraPresetId"], message: "Sharpen and Unblur cannot be combined with an acceleration preset." });
});

export type ImageEditRequest = z.infer<typeof imageEditRequestSchema>;

export const videoCreateRequestSchema = baseGenerationSchema.extend({
  ...referenceSelectionFields,
  startUploadId: z.string().uuid().optional(), startAssetId: z.string().uuid().optional(),
  endUploadId: z.string().uuid().optional(), endAssetId: z.string().uuid().optional(),
  durationSeconds: z.number().int().min(1).max(3600).default(15), fps: z.number().int().min(1).max(240).optional(), sourceStrength: z.number().finite().min(0).max(1).default(0.85), steps: z.number().int().min(1).max(1000).optional(), guidanceScale: z.number().finite().min(0).max(100).optional(),
}).refine((value) => !(value.startUploadId && value.startAssetId), { message: "Choose only one start image." })
  .refine((value) => !(value.endUploadId && value.endAssetId), { message: "Choose only one end image." })
  .refine((value) => countReferences(value) <= 8, { message: "Choose no more than 8 reference images.", path: ["referenceUploadIds"] });;

export type VideoCreateRequest = z.infer<typeof videoCreateRequestSchema>;
export type LoraSelection = z.infer<typeof loraSelectionSchema>;

export type JobRequestSnapshot =
  | { workflowType: "image-create"; request: ImageCreateRequest }
  | { workflowType: "image-edit"; request: ImageEditRequest }
  | { workflowType: "video-create"; request: VideoCreateRequest };