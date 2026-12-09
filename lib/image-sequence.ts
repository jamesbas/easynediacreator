import { fiboCaptionShape, fiboEditShape } from "@/lib/prompt-enhancer/fibo-prompt";
import { normalizeWanGpPrompt } from "@/lib/wan-gp/prompt";

export const SEQUENCE_MIN_IMAGES = 2;
export const SEQUENCE_MAX_IMAGES = 10;
export const SEQUENCE_DEFAULT_IMAGES = 4;
export const MAX_SEQUENCE_PROMPT_CHARS = 4000;
export const MAX_SEQUENCE_CONCEPT_CHARS = 4000;

/** A sequence is queued whole, so it can never be longer than the queue. */
export function sequenceImageLimit(maxQueuedJobs: number) {
  return Math.min(SEQUENCE_MAX_IMAGES, maxQueuedJobs);
}

/** Which caption schema a Fibo JSON frame must satisfy: reference-conditioned frames carry an edit instruction. */
export type FiboFrameShape = "scene" | "edit";

export class SequenceValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.length === 1 ? issues[0] : `${issues[0]} (${issues.length - 1} more issue${issues.length === 2 ? "" : "s"})`);
  }
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, inner]) => [key, sortKeys(inner)]));
  return value;
}

function looksLikeJson(prompt: string) { return prompt.trim().startsWith("{"); }

/** Two frames are duplicates when they would render the same request. */
export function sequenceComparisonKey(prompt: string) {
  const trimmed = prompt.trim();
  if (looksLikeJson(trimmed)) {
    try { return JSON.stringify(sortKeys(JSON.parse(trimmed))); } catch { /* compared as text below */ }
  }
  return normalizeWanGpPrompt(trimmed).replace(/\s+/g, " ").toLocaleLowerCase();
}

/**
 * Every reason the set cannot be queued, each naming its frame. The whole set
 * is rejected if any frame fails, so a partial sequence is never queued.
 */
export function findSequencePromptIssues(prompts: string[], options: { fibo?: FiboFrameShape } = {}) {
  const issues: string[] = [];
  const seen = new Map<string, number>();
  prompts.forEach((prompt, index) => {
    const frame = index + 1;
    const trimmed = prompt.trim();
    if (!trimmed) { issues.push(`Frame ${frame} is blank.`); return; }
    if (trimmed.length > MAX_SEQUENCE_PROMPT_CHARS) issues.push(`Frame ${frame} is longer than ${MAX_SEQUENCE_PROMPT_CHARS} characters.`);
    if (options.fibo && looksLikeJson(trimmed)) {
      let parsed: unknown;
      try { parsed = JSON.parse(trimmed); } catch { issues.push(`Frame ${frame} is not valid Fibo JSON.`); }
      if (parsed !== undefined) {
        const result = (options.fibo === "edit" ? fiboEditShape : fiboCaptionShape).safeParse(parsed);
        if (!result.success) {
          const issue = result.error.issues[0];
          issues.push(`Frame ${frame} does not match the Fibo ${options.fibo === "edit" ? "reference caption" : "scene caption"} format (${issue.path.join(".") || "caption"}: ${issue.message}).`);
        }
      }
    }
    const key = sequenceComparisonKey(trimmed);
    const earlier = seen.get(key);
    if (earlier) issues.push(`Frame ${frame} repeats frame ${earlier}. Each frame needs its own prompt.`);
    else seen.set(key, frame);
  });
  return issues;
}
