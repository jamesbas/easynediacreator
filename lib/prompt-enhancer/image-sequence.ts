import { z } from "zod";
import { config } from "@/lib/config";
import { findSequencePromptIssues, MAX_SEQUENCE_CONCEPT_CHARS, MAX_SEQUENCE_PROMPT_CHARS, SEQUENCE_MAX_IMAGES, SEQUENCE_MIN_IMAGES, sequenceImageLimit, type FiboFrameShape } from "@/lib/image-sequence";
import { countReferences } from "@/lib/requests";
import { resolveImageCreateContext } from "@/lib/services/image-create-service";
import { runPlanningGpuTask } from "@/lib/services/job-runner";
import { logger } from "@/lib/telemetry";
import { exclusionDirective, imagePromptDirective } from "./directives";
import { clampPrompt, VISION_DIRECTIVE } from "./enhance";
import { familyOfModelType } from "./family";
import { FIBO_CAPTION_DIRECTIVE, fiboCaptionShape, fiboEditShape } from "./fibo-prompt";
import { resolveEnhancerImages } from "./images";
import { completeJson, isPromptEnhancerConfigured, type EnhancerFailure } from "./lm-studio";

const imageId = z.string().uuid();

export const imageSequenceDraftRequestSchema = z.object({
  concept: z.string().trim().min(1, "Describe the sequence before drafting prompts.").max(MAX_SEQUENCE_CONCEPT_CHARS),
  imageCount: z.number().int().min(SEQUENCE_MIN_IMAGES, `A sequence needs at least ${SEQUENCE_MIN_IMAGES} images.`).max(SEQUENCE_MAX_IMAGES, `A sequence can have at most ${SEQUENCE_MAX_IMAGES} images.`),
  modelKey: z.string().min(1).max(200),
  referenceUploadIds: z.array(imageId).max(8).optional(),
  referenceAssetIds: z.array(imageId).max(8).optional(),
  characterReferenceIds: z.array(imageId).max(8).optional(),
}).refine((value) => countReferences(value) <= 8, { message: "Choose no more than 8 reference images.", path: ["referenceUploadIds"] });
export type ImageSequenceDraftRequest = z.infer<typeof imageSequenceDraftRequestSchema>;

export class ImageSequenceDraftError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Prose prompts are asked to stay well inside the limit so ten of them fit one completion. */
const PROSE_FRAME_BUDGET_CHARS = 1500;
const FIBO_FRAME_BUDGET_CHARS = 3000;

const SEQUENCE_SYSTEM = [
  "You plan an ordered sequence of still images for a locally hosted WanGP generation studio. You are given one concept and a frame count, and you write one standalone prompt per frame for the exact model that will render them.",
  "Every frame is rendered separately, with no memory of the others. Repeat the stable details in every prompt, in the same words: the subject's identifying features (colour, make, wardrobe, materials, markings), the location, the camera position, lens and framing, the time of day and light, and the visual style.",
  "Change only what this step of the concept requires. Advance the action one step per frame, in the order the concept describes it, so the first frame is the first moment and the last frame is the final one.",
  "Each prompt describes one still image and must make sense on its own. Never refer to other frames, to earlier or later moments, or to \"the same\" anything.",
  "Reproduce exactly, in every prompt where it belongs, anything the user put in quotation marks, any lettering they asked for, and any trigger words or proper names they used.",
  "Keep the user's subject, setting and intent. Do not add characters, locations or story beats they did not ask for.",
  "No two prompts may be the same; each one shows its own step.",
  "Answer with JSON only. No preamble, no explanation, no markdown.",
].join(" ");

const PROSE_RULES = [
  "Say what is present, never what is absent. A text encoder has no operator for \"no\" — \"no clutter\" renders clutter — so write the thing to show instead.",
  "Describe what is seen rather than naming a feeling.",
  "Do not invent readable text, signs, logos or watermarks unless the user asked for them.",
].join(" ");

function referenceNote(count: number) {
  if (!count) return "";
  return `${count} reference image${count === 1 ? " is" : "s are"} attached to every frame to condition the render. Name the people or objects they show and what they do in each frame, but do not describe their faces in detail — the photograph carries the likeness and a written face competes with it.`;
}

function failureMessage(reason: EnhancerFailure, detail: string, imageCount: number) {
  switch (reason) {
    case "not_configured": return "Drafting a sequence needs LM Studio. Set LM_STUDIO_BASE_URL to your LM Studio server; Single image still works without it.";
    case "no_model": return "No model is loaded in LM Studio. Load one, or pin it with LM_STUDIO_MODEL, then draft again.";
    case "request_failed": return /timeout|timed out|aborted/i.test(detail)
      ? "LM Studio did not finish the draft in time. Try fewer images or raise LM_STUDIO_TIMEOUT_MS, then draft again."
      : `LM Studio could not be reached (${detail.slice(0, 200)}). Check that it is running, then draft again.`;
    case "schema_mismatch": return `The language model did not return exactly ${imageCount} usable prompts (${detail}). Draft again.`;
    default: return `The language model did not return a usable draft. ${detail} Draft again.`.replace(/\s+/g, " ");
  }
}

/**
 * Drafts the whole sequence in one completion, so every frame can share the
 * same visual details while the action advances. Nothing is queued here; the
 * prompts go back to the user for review and approval.
 */
export async function draftImageSequence(input: ImageSequenceDraftRequest) {
  if (!isPromptEnhancerConfigured()) throw new ImageSequenceDraftError(failureMessage("not_configured", "", input.imageCount), 501);
  const limit = sequenceImageLimit(config.MAX_QUEUED_JOBS);
  if (limit < SEQUENCE_MIN_IMAGES) throw new ImageSequenceDraftError(`Image sequences need room for at least ${SEQUENCE_MIN_IMAGES} queued jobs. Raise MAX_QUEUED_JOBS to use them.`, 409);
  if (input.imageCount > limit) throw new ImageSequenceDraftError(`Choose at most ${limit} images; the job queue holds ${config.MAX_QUEUED_JOBS}.`, 400);

  let context;
  try { context = await resolveImageCreateContext(input); }
  catch (error) { throw new ImageSequenceDraftError(error instanceof Error ? error.message : "The selected model or references are not available.", 409); }
  const { model, references } = context;
  const family = familyOfModelType(model.modelType);
  const fibo: FiboFrameShape | undefined = family === "fibo" ? (references.length ? "edit" : "scene") : undefined;
  // The planner previews at most four references; WanGP still receives the full approved set.
  const images = references.length ? await resolveEnhancerImages(input) : [];
  const count = input.imageCount;

  const frameShape = fibo === "edit" ? fiboEditShape : fibo === "scene" ? fiboCaptionShape : z.object({ prompt: z.string().trim().min(1) });
  const schema = z.object({ frames: z.array(frameShape).length(count) });
  const system = fibo
    ? [
      SEQUENCE_SYSTEM,
      imagePromptDirective(family),
      FIBO_CAPTION_DIRECTIVE.replace("under 4000 characters", `under ${FIBO_FRAME_BUDGET_CHARS} characters per frame`),
      fibo === "edit"
        ? "Each frame has exactly two fields: structured_caption, the desired-result scene JSON for that frame, and edit_instruction, a concise nonempty instruction saying how the references appear in that frame."
        : "Each frame is a complete scene caption, using concrete visible details instead of vague quality adjectives.",
      fibo === "edit" ? `There are ${references.length} ordered reference images, <image_1> onward in supplied order, attached to every frame. Do not invent additional image references.` : "",
      fibo === "edit" ? (images.length ? VISION_DIRECTIVE : "Image content is not available here; do not guess unseen details.") : "",
      `Return JSON with one key, "frames": an array of exactly ${count} caption objects in frame order.`,
    ]
    : [
      SEQUENCE_SYSTEM,
      PROSE_RULES,
      "You are writing still-image prompts: subject, setting, composition, light and finish.",
      referenceNote(references.length),
      images.length ? VISION_DIRECTIVE : "",
      imagePromptDirective(family),
      exclusionDirective(family),
      `Return JSON with one key, "frames": an array of exactly ${count} objects in frame order, each with one string key, "prompt". Keep each prompt under ${PROSE_FRAME_BUDGET_CHARS} characters.`,
    ];

  const result = await runPlanningGpuTask(() => completeJson<{ frames: unknown[] }>({
    system: system.filter(Boolean).join("\n\n"),
    user: `Concept:\n${input.concept}\n\nWrite exactly ${count} frames.`,
    schema: schema as unknown as z.ZodType<{ frames: unknown[] }>,
    schemaName: fibo ? `fibo-${fibo}-sequence` : "image-sequence",
    jsonSchema: z.toJSONSchema(schema),
    images,
  }));
  if (!result.ok) throw new ImageSequenceDraftError(failureMessage(result.reason, result.detail, count), result.reason === "not_configured" ? 501 : 502);

  const prompts = fibo
    ? result.value.frames.map((frame) => JSON.stringify(frame, null, 2))
    : (result.value.frames as { prompt: string }[]).map((frame) => clampPrompt(frame.prompt, MAX_SEQUENCE_PROMPT_CHARS));
  const issues = findSequencePromptIssues(prompts, { fibo });
  if (issues.length) throw new ImageSequenceDraftError(`The draft could not be used: ${issues[0]} Draft again.`, 502);

  logger.info({ event: "image_sequence.drafted", modelType: model.modelType, family, model: result.model, frames: count, references: references.length, images: images.length }, "Image sequence drafted");
  return { prompts, modelKey: model.key, family, model: result.model };
}
