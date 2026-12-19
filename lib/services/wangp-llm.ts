import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "@/lib/config";
import { WANGP_ENGINE_NAME, type LlmActivity, type LlmCallTotals, type WangpLlmState } from "@/lib/prompt-enhancer/engines";
import { getAppPreferences } from "@/lib/runtime/app-preferences";
import { logger } from "@/lib/telemetry";

/**
 * The WanGP LLM server's process (`wangp-llm-server/`): started when a prompt
 * needs rewriting, ended to give the GPU back to a render.
 *
 * Ending the process is the unload. WanGP's engine keeps experts in VRAM and
 * more in pinned RAM through its own allocators, and only process exit returns
 * all of it.
 *
 * The server is spawned detached with an idle timeout of its own, so a restart
 * of EasyMediaGen finds a loaded model on its port rather than orphaning it,
 * and a forgotten one still lets go of the card.
 */

export class WangpLlmError extends Error {}

export type WangpLlmHealth = {
  state: WangpLlmState;
  /** Whether the server process answered. */
  reachable: boolean;
  model: string;
  error: string;
  pid?: number;
  activity: LlmActivity | null;
  last: LlmCallTotals | null;
};

/** Exported for tests, which cannot wait out real load times. */
export const wangpLlmTiming = { pollMs: 1000, stopTimeoutMs: 30_000 };

/**
 * `seen`: this process has started a server or found one answering, so one may still be running.
 * `pendingLoads`: loads under way that have not spawned or found a server yet, reported as starting.
 */
type ProcessState = { child: ChildProcess | null; childExit: string | null; starting: Promise<WangpLlmHealth> | null; seen: boolean; pendingLoads: number };
const shared = globalThis as unknown as { easyMediaWangpLlm?: ProcessState };
function processState() {
  shared.easyMediaWangpLlm ??= { child: null, childExit: null, starting: null, seen: false, pendingLoads: 0 };
  return shared.easyMediaWangpLlm;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** The WanGP engine to load. Settings win over `WANGP_LLM_ENGINE`, which only applies until a choice is saved. */
export async function getWangpEngineChoice(): Promise<{ engine: string; source: "settings" | "environment" }> {
  const { wangpLlmEngine } = await getAppPreferences();
  return wangpLlmEngine ? { engine: wangpLlmEngine, source: "settings" } : { engine: config.WANGP_LLM_ENGINE, source: "environment" };
}

export function wangpModelId(engine: string) {
  return `wangp/${engine}`;
}

/**
 * Blank follows WanGP's own `prompt_enhancer_quantization`, which names a
 * Qwen3.8 file (`gguf_q3`) that Qwen4 does not ship, so Qwen4 gets the build
 * recommended for 16 GB cards instead.
 */
export function wangpQuantization(engine: string) {
  return config.WANGP_LLM_QUANTIZATION || (engine === "qwen4_35b_a3b" ? "gguf_iq4_xs" : "");
}

function origin() {
  return new URL(config.WANGP_LLM_URL).origin;
}

/** The OpenAI-compatible base URL. */
export function wangpLlmBaseUrl() {
  return `${origin()}/v1`;
}

export function wangpLlmLogPath() {
  return config.WANGP_LLM_LOG_PATH ?? path.join(os.tmpdir(), "easy-media-wangp-llm.log");
}

function activityOf(raw: unknown): LlmActivity | null {
  if (!raw || typeof raw !== "object") return null;
  const activity = raw as Record<string, unknown>;
  return {
    phase: activity.phase === "writing" ? "writing" : "reading",
    promptTokens: count(activity.promptTokens),
    completionTokens: count(activity.completionTokens),
    tokensPerSecond: count(activity.tokensPerSecond),
    seconds: count(activity.seconds),
    warmingUp: activity.warmingUp === true,
  };
}

function totalsOf(raw: unknown): LlmCallTotals | null {
  if (!raw || typeof raw !== "object") return null;
  const totals = raw as Record<string, unknown>;
  return { promptTokens: count(totals.promptTokens), completionTokens: count(totals.completionTokens), tokensPerSecond: count(totals.tokensPerSecond), seconds: count(totals.seconds) };
}

function childRunning() {
  const { child, childExit } = processState();
  return child !== null && child.exitCode === null && child.signalCode === null && childExit === null;
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** What the server and the process this module spawned say, without counting loads that have not reached either yet. */
async function readHealth(timeoutMs: number): Promise<WangpLlmHealth> {
  const fallbackModel = wangpModelId((await getWangpEngineChoice()).engine);
  const empty = { model: fallbackModel, error: "", activity: null, last: null };
  try {
    const response = await fetch(`${origin()}/health`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (response.ok) {
      const body = (await response.json()) as Record<string, unknown>;
      // Only our server's answer counts: anything else on the port is not a model we can unload.
      if ((body.state === "loading" || body.state === "ready" || body.state === "failed") && typeof body.model === "string") {
        processState().seen = true;
        return {
          state: body.state,
          reachable: true,
          model: body.model,
          error: typeof body.error === "string" ? body.error : "",
          ...(typeof body.pid === "number" ? { pid: body.pid } : {}),
          activity: activityOf(body.activity),
          last: totalsOf(body.last),
        };
      }
    }
  } catch {
    // Not answering is the normal unloaded state.
  }
  if (childRunning()) return { ...empty, state: "starting", reachable: false };
  const { childExit } = processState();
  if (childExit) return { ...empty, state: "failed", reachable: false, error: childExit };
  return { ...empty, state: "stopped", reachable: false };
}

/** The engine's state as the rest of the app should see it: a load still emptying LM Studio is already starting. */
export async function getWangpLlmHealth(timeoutMs = 3000): Promise<WangpLlmHealth> {
  const health = await readHealth(timeoutMs);
  return health.state === "stopped" && processState().pendingLoads > 0 ? { ...health, state: "starting" } : health;
}

export function resolveWangpPython() {
  if (config.WANGP_LLM_PYTHON) return config.WANGP_LLM_PYTHON;
  // Pinokio has named WanGP's virtual environment each of these over time.
  for (const folder of ["venv", "env", ".venv"]) {
    const windows = path.join(config.WANGP_LLM_APP_DIR, folder, "Scripts", "python.exe");
    if (fs.existsSync(windows)) return windows;
    const posix = path.join(config.WANGP_LLM_APP_DIR, folder, "bin", "python");
    if (fs.existsSync(posix)) return posix;
  }
  throw new WangpLlmError(`No WanGP Python was found under ${config.WANGP_LLM_APP_DIR}. Set WANGP_LLM_APP_DIR to WanGP's app folder (the one holding wgp.py), or WANGP_LLM_PYTHON.`);
}

export function wangpServerScript() {
  const script = config.WANGP_LLM_SERVER_SCRIPT ?? path.join(process.cwd(), "wangp-llm-server", "wangp_llm_server.py");
  if (!fs.existsSync(script)) throw new WangpLlmError(`The WanGP LLM server script is missing: ${script}`);
  return script;
}

/** Why WanGP's engine cannot be started on this machine, or `undefined` when nothing obvious is missing. */
export function wangpLlmSetupProblem() {
  try {
    if (!fs.existsSync(path.join(config.WANGP_LLM_APP_DIR, "wgp.py"))) return `WanGP was not found at ${config.WANGP_LLM_APP_DIR}. Set WANGP_LLM_APP_DIR to WanGP's app folder (the one holding wgp.py).`;
    resolveWangpPython();
    wangpServerScript();
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function wangpLlmServerArgs(script: string, engine: string) {
  // Passed as an argument array with no shell, but a name that looks like a flag would still be read as one.
  if (!WANGP_ENGINE_NAME.test(engine)) throw new WangpLlmError(`Not a WanGP engine name: ${engine}`);
  const url = new URL(config.WANGP_LLM_URL);
  return [
    "-u", script,
    "--app", config.WANGP_LLM_APP_DIR,
    "--host", url.hostname.replace(/^\[|\]$/g, ""),
    "--port", url.port || "80",
    "--engine", engine,
    "--quantization", wangpQuantization(engine),
    "--thinking", "off",
    // Sizes the KV cache: the answer plus any thinking that precedes it.
    "--max-tokens", String(config.WANGP_LLM_MAX_TOKENS + config.WANGP_LLM_THINKING_BUDGET),
    "--default-max-tokens", String(config.WANGP_LLM_MAX_TOKENS),
    "--idle-exit-seconds", String(config.WANGP_LLM_IDLE_EXIT_SECONDS),
  ];
}

function spawnServer(engine: string) {
  const python = resolveWangpPython();
  const args = wangpLlmServerArgs(wangpServerScript(), engine);
  const log = wangpLlmLogPath();
  const fd = fs.openSync(log, "a");
  const current = processState();
  current.childExit = null;
  current.seen = true;
  try {
    const started = spawn(python, args, {
      cwd: path.dirname(args[1]),
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
      // WanGP's progress bars would otherwise fill the log with carriage returns.
      env: { ...process.env, TQDM_DISABLE: "1", PYTHONUNBUFFERED: "1" },
    });
    current.child = started;
    started.on("error", (error) => {
      current.childExit = `Could not start the WanGP LLM server: ${error.message}`;
    });
    started.on("exit", (code, signal) => {
      if (current.child === started) current.childExit = `The WanGP LLM server exited (${signal ?? `code ${code}`}) before it was ready. See ${log}.`;
    });
    started.unref();
  } finally {
    fs.closeSync(fd);
  }
  logger.info({ event: "llm.wangp.spawn", engine, log }, "Starting WanGP's language-model engine");
}

async function waitUntilReady() {
  const deadline = Date.now() + config.WANGP_LLM_START_TIMEOUT_MS;
  for (;;) {
    const health = await readHealth(3000);
    if (health.state === "ready") return health;
    if (health.state === "failed") throw new WangpLlmError(`WanGP's engine failed to load: ${health.error}`);
    if (health.state === "stopped") throw new WangpLlmError(`The WanGP LLM server stopped while loading. See ${wangpLlmLogPath()}.`);
    if (Date.now() >= deadline) throw new WangpLlmError(`WanGP's engine was not ready within ${Math.round(config.WANGP_LLM_START_TIMEOUT_MS / 1000)} s. See ${wangpLlmLogPath()}.`);
    await sleep(wangpLlmTiming.pollMs);
  }
}

async function start() {
  const { engine } = await getWangpEngineChoice();
  let health = await readHealth(3000);
  // `wangp` resolves inside the server, so any engine it loaded will do.
  const wrongModel = health.reachable && engine !== "wangp" && health.model !== wangpModelId(engine);
  if (wrongModel || (health.state === "failed" && health.reachable)) {
    // A failed load may have wanted memory that is free now; one fresh process is worth a try.
    await stopWangpLlm();
    health = await readHealth(3000);
  }
  if (health.state === "ready") return health;
  if (health.state === "stopped" || health.state === "failed") spawnServer(engine);
  const ready = await waitUntilReady();
  // Answering on its port, it is tracked by HTTP and PID from here; a later exit (idle, or a
  // stop) is then the normal unloaded state rather than a failed load.
  const current = processState();
  current.child = null;
  current.childExit = null;
  logger.info({ event: "llm.wangp.ready", model: ready.model }, "WanGP's language-model engine is ready");
  return ready;
}

/**
 * Reports a load as starting from the moment it is asked for, before it has
 * emptied LM Studio or spawned anything, so a status read straight after
 * shows it.
 */
export async function withWangpLoad<T>(work: () => Promise<T>): Promise<T> {
  const current = processState();
  current.pendingLoads += 1;
  try {
    return await work();
  } finally {
    current.pendingLoads = Math.max(0, current.pendingLoads - 1);
  }
}

/** Start the server if it is not running and wait until the model is loaded. Concurrent callers share one start. */
export function startWangpLlm(): Promise<WangpLlmHealth> {
  const current = processState();
  current.starting ??= start().finally(() => {
    current.starting = null;
  });
  return current.starting;
}

/**
 * End the server, and with it every byte of VRAM and pinned RAM it held.
 * Resolves true when a running server was stopped, false when none was running.
 */
export async function stopWangpLlm(): Promise<boolean> {
  const current = processState();
  const health = await readHealth(3000);
  if (!health.reachable) {
    if (childRunning()) current.child?.kill();
    return false;
  }
  await fetch(`${origin()}/shutdown`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000) }).catch(() => undefined);

  const deadline = Date.now() + wangpLlmTiming.stopTimeoutMs;
  for (;;) {
    // The process, not the port: a server that stops answering may still hold the card.
    const gone = health.pid !== undefined ? !processAlive(health.pid) : !(await readHealth(3000)).reachable;
    if (gone) break;
    if (Date.now() >= deadline) throw new WangpLlmError("The WanGP LLM server did not exit after being asked to. End it before generating, or the render may run out of memory.");
    await sleep(wangpLlmTiming.pollMs);
  }
  current.child = null;
  current.childExit = null;
  logger.info({ event: "llm.wangp.stopped", model: health.model }, "Stopped WanGP's language-model engine");
  return true;
}

/** Whether this process has started WanGP's engine or found it running. */
export function wangpLlmSeen() {
  return processState().seen;
}

export function resetWangpLlmForTests() {
  shared.easyMediaWangpLlm = undefined;
}
