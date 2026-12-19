import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "@/lib/config";
import { getPromptEnhancerEngine, getPromptEnhancerEngineSync } from "@/lib/prompt-enhancer/engine-choice";
import { forgetResolvedModel } from "@/lib/prompt-enhancer/lm-studio";
import { getWangpLlmHealth, stopWangpLlm, wangpLlmSeen } from "@/lib/services/wangp-llm";
import { logger } from "@/lib/telemetry";

/**
 * Control of the local language-model runtimes: LM Studio, and WanGP's own
 * engine (`wangp-llm`).
 *
 * Prompt enhancement and generation compete for the same GPU, and LM Studio
 * holds its model resident long after a rewrite finishes — its default idle TTL
 * is an hour — so the next WanGP render finds no VRAM and dies with an
 * out-of-memory hint. Evicting the language model before a job is submitted is
 * what lets the two halves coexist on one card. WanGP's engine runs in a
 * process of its own, and ending that process is its unload.
 *
 * LM Studio's residency is read over its REST API; unloading goes through its
 * `lms` CLI, which is the only interface that exposes it.
 */

const run = promisify(execFile);

/** A missing CLI is a standing condition, so it is reported once rather than per job. */
let cliMissingReported = false;

/**
 * Whether prompting and rendering share the GPU and must take turns. WanGP's
 * engine always runs beside WanGP, so choosing it is enough.
 */
export async function isRuntimeControlEnabled() {
  if (!config.LM_STUDIO_UNLOAD_BEFORE_GENERATION) return false;
  return Boolean(config.LM_STUDIO_BASE_URL) || (await getPromptEnhancerEngine()).engine === "wangp";
}

/** LM Studio's native API sits at `/api/v0` on the same origin as the `/v1` one. */
function restOrigin() {
  try {
    return config.LM_STUDIO_BASE_URL ? new URL(config.LM_STUDIO_BASE_URL).origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Which models are resident right now.
 *
 * Never cached: the whole point of the reading is that it changes underneath us
 * — a model can be loaded from LM Studio's own window between two calls. An
 * unreachable server means nothing is holding VRAM we can free, which is a
 * normal state rather than an error.
 */
export async function getLoadedModels(): Promise<string[]> {
  const origin = restOrigin();
  if (!origin) return [];
  try {
    const response = await fetch(`${origin}/api/v0/models`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return [];
    const body = (await response.json()) as { data?: { id?: unknown; state?: unknown }[] };
    return (body.data ?? []).filter((model) => model.state === "loaded").map((model) => (typeof model.id === "string" ? model.id : "")).filter(Boolean);
  } catch {
    return [];
  }
}

async function lms(args: string[]) {
  // execFile, not exec: arguments are passed as an array with no shell, and the
  // path comes from configuration rather than from any request.
  const { stdout, stderr } = await run(config.LM_STUDIO_CLI_PATH, args, { timeout: config.LM_STUDIO_CLI_TIMEOUT_MS, windowsHide: true });
  return `${stdout}${stderr}`.trim();
}

/**
 * Evict every loaded language model so the GPU is free for the render: WanGP's
 * engine and LM Studio both, whichever is selected, because switching engines
 * in Settings can leave the other one holding the card.
 *
 * Total by design: a generation must never fail because the machine that writes
 * prompts could not be reached. The worst case is the out-of-memory this exists
 * to prevent, which is no worse than not trying.
 */
export async function releaseGpuForGeneration(context: { jobId: string }): Promise<string[]> {
  if (!config.LM_STUDIO_UNLOAD_BEFORE_GENERATION) return [];
  // Read without yielding: with no language model in play, a render must not wait on anything.
  const wangpMayRun = getPromptEnhancerEngineSync().engine === "wangp" || wangpLlmSeen();
  if (!wangpMayRun && !config.LM_STUDIO_BASE_URL) return [];
  return [...wangpMayRun ? await stopWangpEngine(context) : [], ...await evictLmStudio(context)];
}

/** WanGP's engine, ended if it is running or starting. A server that is not running answers nothing, quickly. */
async function stopWangpEngine(context: { jobId: string }) {
  try {
    const health = await getWangpLlmHealth();
    if (!health.reachable && health.state !== "starting") return [];
    // A server still starting is killed rather than asked, and frees nothing it had loaded.
    if (!(await stopWangpLlm())) return [];
    logger.info({ event: "llm.runtime.wangp_stopped", ...context, model: health.model }, "Stopped WanGP's language-model engine before generation");
    return [health.model];
  } catch (error) {
    logger.warn({ event: "llm.runtime.wangp_stop_failed", ...context, message: error instanceof Error ? error.message : String(error) }, "Could not stop WanGP's language-model engine before generation");
    return [];
  }
}

/**
 * Empty LM Studio. Also used before WanGP's engine loads: two planning-sized
 * models do not fit on one card side by side.
 */
export async function evictLmStudio(context: { jobId: string }): Promise<string[]> {
  if (!config.LM_STUDIO_BASE_URL || !config.LM_STUDIO_UNLOAD_BEFORE_GENERATION) return [];
  const loaded = await getLoadedModels();
  if (!loaded.length) return [];
  try {
    const output = await lms(["unload", "--all"]);
    forgetResolvedModel();
    logger.info({ event: "llm.runtime.unloaded", ...context, models: loaded, output: output.slice(0, 200) }, "Evicted LM Studio models before generation");
    return loaded;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ENOENT/.test(message)) {
      if (!cliMissingReported) {
        cliMissingReported = true;
        logger.warn({ event: "llm.runtime.cli_missing", cliPath: config.LM_STUDIO_CLI_PATH }, "Could not find the LM Studio CLI (`lms`); the GPU will not be freed before generation");
      }
      return [];
    }
    logger.warn({ event: "llm.runtime.unload_failed", ...context, message }, "Could not evict LM Studio models before generation");
    return [];
  }
}

export function resetRuntimeWarningsForTests() {
  cliMissingReported = false;
}
