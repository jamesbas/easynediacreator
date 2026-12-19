import type { ZodType } from "zod";

/**
 * What every prompt engine shares: the request a rewrite makes, the reasons it
 * can fail, and how JSON is recovered from what a model actually wrote.
 *
 * Every failure is returned rather than thrown, because enhancement is an
 * enhancement — the form has to stay usable when the model is unavailable.
 */

export type EnhancerFailure =
  | "not_configured"
  | "no_model"
  | "request_failed"
  | "empty_response"
  | "unparseable_json"
  | "schema_mismatch";

export type CompletionResult<T> = { ok: true; value: T; model: string } | { ok: false; reason: EnhancerFailure; detail: string };

export type CompleteJsonOptions<T> = {
  system: string;
  user: string;
  schema: ZodType<T>;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  images?: { label: string; dataUrl: string }[];
};

/**
 * Pull an object out of whatever the model actually said.
 *
 * Reasoning models inline their thinking as a `<think>` block or split it into
 * `reasoning_content`; instruction-tuned models wrap answers in code fences.
 * Neither is an error, so both are unwrapped before parsing, and the two slips
 * a model makes without a grammar are repaired (see `repairJson`).
 *
 * With `closeUnfinished`, a reply one or two brackets short is closed too. Only
 * for a reply the model ended itself: one cut off by the token limit is missing
 * content, not punctuation, and closing it would pass a truncated answer off as
 * whole.
 */
export function extractJson(content: string, options: { closeUnfinished?: boolean } = {}): unknown {
  const withoutThinking = content.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(withoutThinking)?.[1];
  const candidates = [fenced, withoutThinking].filter((candidate): candidate is string => Boolean(candidate?.trim()));

  for (const candidate of candidates) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    const sliced = start >= 0 && end > start ? candidate.slice(start, end + 1) : undefined;
    for (const text of [candidate, sliced]) {
      const parsed = text === undefined ? undefined : parseLenient(text);
      if (parsed) return parsed.value;
    }
  }
  if (options.closeUnfinished) {
    for (const candidate of candidates) {
      const start = candidate.indexOf("{");
      const closed = start >= 0 ? closedJson(candidate.slice(start)) : undefined;
      const parsed = closed === undefined ? undefined : parseLenient(closed);
      if (parsed) return parsed.value;
    }
  }
  return undefined;
}

function parseLenient(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    const repaired = repairJson(text);
    if (repaired === undefined) return undefined;
    try {
      return { value: JSON.parse(repaired) };
    } catch {
      return undefined;
    }
  }
}

/**
 * The text with two slips a model makes without a grammar corrected, or
 * `undefined` when it has neither.
 *
 * A bare identifier is quoted only where a key belongs (after `{` or `,`, and
 * followed by `:`), so `true`, `null` and numbers are left alone, and a trailing
 * comma before `}` or `]` is dropped. Nothing inside a string is touched.
 */
export function repairJson(text: string): string | undefined {
  let out = "";
  let inString = false;
  let escaped = false;
  let changed = false;
  // Index in `out` of the last character outside a string that is not whitespace.
  let lastSignificant = -1;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        inString = false;
        lastSignificant = out.length - 1;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if ((char === "}" || char === "]") && lastSignificant >= 0 && out[lastSignificant] === ",") {
      out = out.slice(0, lastSignificant) + out.slice(lastSignificant + 1);
      changed = true;
    } else if (/[A-Za-z_$]/.test(char) && lastSignificant >= 0 && /[{,]/.test(out[lastSignificant])) {
      const name = /^[A-Za-z_$][\w$]*/.exec(text.slice(index))![0];
      if (/^\s*:/.test(text.slice(index + name.length))) {
        out += `"${name}"`;
        changed = true;
      } else {
        out += name;
      }
      index += name.length - 1;
      lastSignificant = out.length - 1;
      continue;
    }
    out += char;
    if (!/\s/.test(char)) lastSignificant = out.length - 1;
  }
  return changed ? out : undefined;
}

/** Most brackets a reply may be missing and still count as finished. */
const MAX_MISSING_CLOSERS = 2;

/**
 * The text with its unclosed brackets closed, or `undefined` when it does not
 * end like a finished answer: inside a string, after a comma or colon, or so
 * many levels short that something other than punctuation is missing.
 */
function closedJson(text: string) {
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") open.push("}");
    else if (char === "[") open.push("]");
    else if ((char === "}" || char === "]") && open.pop() !== char) return undefined;
  }
  const body = text.trimEnd();
  if (inString || open.length === 0 || open.length > MAX_MISSING_CLOSERS || /[,:[{]$/.test(body)) return undefined;
  return body + open.reverse().join("");
}

/** The first two schema issues, worded for a person. */
export function describeIssues(issues: { path: PropertyKey[]; message: string }[]) {
  return issues.slice(0, 2).map((issue) => `${issue.path.map(String).join(".") || "response"}: ${issue.message}`).join("; ");
}
