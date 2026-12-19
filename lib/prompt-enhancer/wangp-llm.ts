import { config } from "@/lib/config";
import { evictLmStudio } from "@/lib/services/llm-runtime";
import { getWangpLlmHealth, startWangpLlm, stopWangpLlm, wangpLlmBaseUrl, wangpLlmSetupProblem, WangpLlmError, withWangpLoad } from "@/lib/services/wangp-llm";
import { logger } from "@/lib/telemetry";
import { describeIssues, extractJson, type CompleteJsonOptions, type CompletionResult } from "./completion";

/**
 * Prompt rewrites on WanGP's own language-model engine, served by
 * `wangp-llm-server` behind an OpenAI-compatible API.
 *
 * Three things differ from LM Studio. It has no grammar-constrained output, so
 * JSON is requested as `json_object`, repaired, and retried once when it comes
 * back malformed. Pictures go through WanGP's vision path, which answers one
 * question: the text before each image is that image's label and only the text
 * after the last one is the request. And it serves one request at a time.
 */

/** The server refuses more; the enhancer never sends this many. */
const MAX_IMAGES = 8;

type ChatChoice = { message?: { content?: string | null }; finish_reason?: string | null };
type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

const shared = globalThis as unknown as { easyMediaWangpChain?: Promise<unknown> };

/**
 * One call at a time across the process. The engine would queue them anyway,
 * but each queued call's timeout would be spent waiting on the one before it.
 */
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const previous = shared.easyMediaWangpChain ?? Promise.resolve();
  // A predecessor's failure must not poison the chain.
  const next = previous.catch(() => undefined).then(task);
  shared.easyMediaWangpChain = next.catch(() => undefined);
  return next;
}

/**
 * Load WanGP's engine if it is not ready, emptying LM Studio first: two
 * planning-sized models do not fit on one card side by side.
 */
export function ensureWangpEngine() {
  return withWangpLoad(async () => {
    const problem = wangpLlmSetupProblem();
    if (problem) throw new WangpLlmError(problem);
    if ((await getWangpLlmHealth()).state !== "ready") await evictLmStudio({ jobId: "wangp-llm-load" });
    return startWangpLlm();
  });
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** An error answer from the server. `broken` when the engine failed on the GPU rather than on the request. */
class EngineError extends Error {
  readonly broken: boolean;
  constructor(status: number, body: string) {
    super(`${status} ${body}`);
    this.broken = status >= 500 && /CUDA|AcceleratorError|kernel/i.test(body);
  }
}

function isTimeout(error: unknown) {
  return error instanceof Error && (error.name === "TimeoutError" || /timed? ?out|aborted/i.test(error.message));
}

function interpret<T>(choice: ChatChoice | undefined, options: CompleteJsonOptions<T>, model: string): CompletionResult<T> {
  const content = choice?.message?.content ?? "";
  const truncated = choice?.finish_reason === "length";
  if (!content.trim()) return { ok: false, reason: "empty_response", detail: truncated ? "The model spent its whole token budget. Raise WANGP_LLM_MAX_TOKENS." : "The model returned nothing." };
  const parsed = extractJson(content, { closeUnfinished: !truncated });
  if (parsed === undefined) return { ok: false, reason: "unparseable_json", detail: truncated ? "The response was cut short. Raise WANGP_LLM_MAX_TOKENS." : "The model did not answer with JSON." };
  const validated = options.schema.safeParse(parsed);
  if (!validated.success) return { ok: false, reason: "schema_mismatch", detail: describeIssues(validated.error.issues) };
  return { ok: true, value: validated.data, model };
}

export function completeJsonWithWangp<T>(options: CompleteJsonOptions<T>): Promise<CompletionResult<T>> {
  return serialize(() => complete(options));
}

async function complete<T>(options: CompleteJsonOptions<T>): Promise<CompletionResult<T>> {
  const problem = wangpLlmSetupProblem();
  if (problem) return { ok: false, reason: "not_configured", detail: problem };
  let model: string;
  try {
    model = (await ensureWangpEngine()).model;
  } catch (error) {
    return { ok: false, reason: "request_failed", detail: errorMessage(error) };
  }

  let images = (options.images ?? []).slice(0, MAX_IMAGES);
  const call = async () => {
    const content: ContentPart[] | string = images.length
      ? [...images.flatMap((image): ContentPart[] => [{ type: "text", text: image.label }, { type: "image_url", image_url: { url: image.dataUrl } }]), { type: "text", text: options.user }]
      : options.user;
    const response = await fetch(`${wangpLlmBaseUrl()}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(config.WANGP_LLM_TIMEOUT_MS),
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: options.system }, { role: "user", content }],
        // `json_schema` is refused: the engine cannot constrain decoding to a grammar.
        response_format: { type: "json_object" },
        temperature: config.WANGP_LLM_TEMPERATURE,
        max_tokens: config.WANGP_LLM_MAX_TOKENS,
        thinking_budget: config.WANGP_LLM_THINKING_BUDGET,
      }),
    });
    if (!response.ok) throw new EngineError(response.status, (await response.text()).slice(0, 300));
    return ((await response.json()) as { choices?: ChatChoice[] }).choices?.[0];
  };

  let retried = false;
  let restarted = false;
  for (;;) {
    let choice: ChatChoice | undefined;
    try {
      choice = await call();
    } catch (error) {
      // A CUDA fault leaves the engine's context unusable, so every later call fails the same way; a fresh process recovers.
      if (!restarted && error instanceof EngineError && error.broken) {
        restarted = true;
        logger.warn({ event: "prompt_enhancer.engine_restart", engine: "wangp", model, message: error.message }, "WanGP's engine failed on the GPU; restarting it and asking once more");
        try {
          await stopWangpLlm();
          model = (await ensureWangpEngine()).model;
        } catch (restartError) {
          return { ok: false, reason: "request_failed", detail: `${error.message} Restarting the engine also failed: ${errorMessage(restartError)}` };
        }
        continue;
      }
      // A rewrite from the text alone beats none; a timeout retried would only double the wait.
      if (images.length && !isTimeout(error)) {
        logger.warn({ event: "prompt_enhancer.vision_rejected", engine: "wangp", model, message: errorMessage(error) }, "WanGP's engine could not read the images; enhancing from text alone");
        images = [];
        continue;
      }
      return { ok: false, reason: "request_failed", detail: errorMessage(error) };
    }
    const result = interpret(choice, options, model);
    // Without a grammar a reply occasionally slips; the slip rarely repeats. A truncated reply would just be truncated again.
    const retryable = !result.ok && (result.reason === "unparseable_json" || result.reason === "schema_mismatch") && choice?.finish_reason !== "length";
    if (!retryable || retried) return result;
    retried = true;
    logger.warn({ event: "prompt_enhancer.retry", engine: "wangp", model, reason: result.ok ? undefined : result.reason }, "WanGP's engine answered in the wrong shape; asking once more");
  }
}
