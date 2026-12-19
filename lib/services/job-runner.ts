import { config } from "@/lib/config";
import { createJob, getJob, isTerminalJob, listBatchJobs, updateJob, type NewJobInput } from "@/lib/runtime/job-registry";
import { registerOutput } from "@/lib/runtime/output-registry";
import type { RuntimeJob } from "@/lib/types";
import { getWanGpClient } from "@/lib/wan-gp";
import { WanGpToolError } from "@/lib/wan-gp/client";
import { normalizeWanGpPromptSettings } from "@/lib/wan-gp/prompt";
import { logger } from "@/lib/telemetry";
import { isRuntimeControlEnabled, releaseGpuForGeneration } from "./llm-runtime";

type QueueItem = { jobId: string; modelType: string; settings: Record<string, unknown> };
export type JobAdmission = { job: Omit<NewJobInput, "batch">; modelType: string; settings: Record<string, unknown> };

type RunnerState = {
  easyMediaQueue?: QueueItem[];
  easyMediaRunning?: number;
  easyMediaRecipes?: Map<string, QueueItem>;
  easyMediaMaskRunning?: boolean;
  /** A sequence draft holds the shared GPU for its language-model completion. */
  easyMediaPlanningRunning?: boolean;
  easyMediaEnhancing?: number;
  /** Enhancements that hold the GPU because their engine (WanGP's own) shares it with renders. */
  easyMediaGpuEnhancing?: number;
  easyMediaPlanningWaiters?: Array<() => void>;
  /** Sequences with a frame in flight; each may hold at most one generation slot. */
  easyMediaActiveBatches?: Set<string>;
  /** Jobs whose WanGP submission has been started but not yet answered. */
  easyMediaSubmitting?: Set<string>;
};
const state = globalThis as unknown as RunnerState;
function queue() { state.easyMediaQueue ??= []; state.easyMediaRunning ??= 0; return state.easyMediaQueue; }
function recipes() { state.easyMediaRecipes ??= new Map(); return state.easyMediaRecipes; }
function activeBatches() { state.easyMediaActiveBatches ??= new Set(); return state.easyMediaActiveBatches; }
function submitting() { state.easyMediaSubmitting ??= new Set(); return state.easyMediaSubmitting; }
function errorDetails(error: unknown) { return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { value: error }; }

export class QueueCapacityError extends Error {}
export class GpuBusyError extends Error {}
/** Polling WanGP failed repeatedly, so whether the render is still running is unknown. */
class WanGpContactLostError extends Error {}

const UNKNOWN_STATE_GUIDANCE = "WanGP may still be rendering this frame. Check the WanGP queue before retrying it; the remaining frames in this sequence were not started.";

/** Jobs still waiting for a slot. Cancelled or removed entries no longer hold a place. */
export function queuedJobCount() { return queue().filter((item) => getJob(item.jobId)?.status === "queued").length; }
export function remainingQueueCapacity() { return Math.max(0, config.MAX_QUEUED_JOBS - queuedJobCount()); }

function assertCapacity(needed: number) {
  const remaining = remainingQueueCapacity();
  if (needed <= remaining) return;
  throw new QueueCapacityError(needed === 1 ? "Job queue is full." : `The job queue has room for ${remaining} more job${remaining === 1 ? "" : "s"}, but this sequence needs ${needed}. No jobs were created.`);
}

function removeFromQueue(jobId: string) {
  const items = queue();
  for (let index = items.length - 1; index >= 0; index -= 1) if (items[index].jobId === jobId) items.splice(index, 1);
}

function pushRecipe(item: QueueItem) {
  const normalizedItem = { ...item, settings: normalizeWanGpPromptSettings(item.settings) };
  recipes().set(item.jobId, normalizedItem);
  removeFromQueue(item.jobId);
  queue().push(normalizedItem);
}

/** Queues a job the caller has already registered. */
export function enqueueJob(item: QueueItem) {
  assertCapacity(1);
  pushRecipe(item);
  logger.info({ event: "job.created", jobId: item.jobId }, "Generation job queued");
  processQueue();
}

/**
 * Registers and queues jobs in one synchronous step: the capacity check, the
 * job records, their retry recipes and their queue places either all happen or
 * none do, and a sequence lands whole and in frame order before any of it runs.
 */
export function admitJobs(admissions: JobAdmission[], batchId?: string): RuntimeJob[] {
  assertCapacity(admissions.length);
  const jobs = admissions.map((admission, index) => {
    const job = createJob(batchId ? { ...admission.job, batch: { id: batchId, index: index + 1, total: admissions.length } } : admission.job);
    pushRecipe({ jobId: job.id, modelType: admission.modelType, settings: admission.settings });
    logger.info({ event: "job.created", jobId: job.id, batchId, frame: job.batch?.index }, "Generation job queued");
    return job;
  });
  processQueue();
  return jobs;
}

function gpuReserved() { return Boolean(state.easyMediaMaskRunning || state.easyMediaPlanningRunning || (state.easyMediaGpuEnhancing ?? 0) > 0); }

/**
 * Fills free generation slots with the earliest eligible jobs. A sequence frame
 * is eligible only while no other frame of its sequence is in flight, so frames
 * render one after another while unrelated work can use any spare slot.
 */
function processQueue() {
  if (gpuReserved()) return;
  const items = queue();
  while ((state.easyMediaRunning ?? 0) < config.MAX_ACTIVE_GENERATION_JOBS) {
    for (let index = items.length - 1; index >= 0; index -= 1) if (getJob(items[index].jobId)?.status !== "queued") items.splice(index, 1);
    const index = items.findIndex((item) => { const batchId = getJob(item.jobId)?.batch?.id; return !batchId || !activeBatches().has(batchId); });
    if (index < 0) return;
    const [item] = items.splice(index, 1);
    const job = getJob(item.jobId)!;
    state.easyMediaRunning = (state.easyMediaRunning ?? 0) + 1;
    if (job.batch) activeBatches().add(job.batch.id);
    submitting().add(job.id);
    void runItem(item, job);
  }
}

async function runItem(item: QueueItem, job: RuntimeJob) {
  const batch = job.batch;
  let submitted = false;
  try {
    // Done here rather than at enqueue: a queued job may wait minutes, and the
    // VRAM has to be free at the moment WanGP loads its checkpoint.
    const evicted = await releaseGpuForGeneration({ jobId: job.id });
    if (getJob(job.id)?.status !== "queued") {
      if (getJob(job.id)?.status === "cancel_requested") updateJob(job.id, { status: "cancelled", statusMessage: "Cancelled before submission" });
      return;
    }
    updateJob(job.id, { statusMessage: evicted.length ? "Freed GPU memory; submitting to WanGP" : "Submitting to WanGP" });
    const client = getWanGpClient();
    const submission = await client.generate(item.modelType, item.settings);
    submitted = true;
    submitting().delete(job.id);
    if (getJob(job.id)?.status === "cancel_requested") {
      // Cancelled while the submission was in flight: stop the render WanGP just accepted.
      updateJob(job.id, { wanGpJobId: submission.jobId, statusMessage: "Cancelling in WanGP" });
      await client.cancelJob(submission.jobId).catch((error) => logger.warn({ event: "job.cancel_failed", jobId: job.id, error: errorDetails(error) }, "WanGP cancellation failed"));
    } else {
      updateJob(job.id, { status: "running", wanGpJobId: submission.jobId, progressPercent: 1, statusMessage: "Submitted to WanGP" });
    }
    logger.info({ event: "job.submitted", jobId: job.id, wanGpJobId: submission.jobId, batchId: batch?.id, frame: batch?.index }, "Generation submitted");
    await poll(job.id, submission.jobId);
  } catch (error) {
    // Only an answer from WanGP confirms a failure; a lost connection or reply leaves the render's fate unknown.
    const stateUnknown = error instanceof WanGpContactLostError || (!submitted && !(error instanceof WanGpToolError));
    const message = error instanceof Error ? error.message : "WanGP generation failed.";
    const current = getJob(job.id);
    if (current?.status === "cancel_requested" && !submitted) updateJob(job.id, { status: "cancelled", statusMessage: "Cancelled" });
    else if (current && !isTerminalJob(current)) {
      const unknownFrame = stateUnknown && batch;
      updateJob(job.id, { status: "failed", statusMessage: unknownFrame ? "WanGP state unknown" : "Generation failed", error: { message: unknownFrame ? `${message} ${UNKNOWN_STATE_GUIDANCE}` : message, ...(stateUnknown ? { code: "wangp_state_unknown" } : {}) } });
    }
    if (stateUnknown && batch) stopUnstartedFrames(batch.id, batch.index);
    logger.error({ event: "job.failed", jobId: job.id, batchId: batch?.id, stateUnknown, error: errorDetails(error) }, "Generation failed");
  } finally {
    submitting().delete(job.id);
    state.easyMediaRunning = Math.max(0, (state.easyMediaRunning ?? 1) - 1);
    if (batch) activeBatches().delete(batch.id);
    processQueue();
  }
}

/** Frees the queue places of a sequence's waiting frames once an earlier frame's outcome is unknown. */
function stopUnstartedFrames(batchId: string, failedIndex: number) {
  for (const frame of listBatchJobs(batchId)) {
    if (frame.status !== "queued" || submitting().has(frame.id)) continue;
    updateJob(frame.id, { status: "cancelled", statusMessage: `Not started: frame ${failedIndex} lost contact with WanGP`, error: { message: `Frame ${failedIndex}'s state in WanGP is unknown, so this frame was not started. Check the WanGP queue, then retry the frames you still need.`, code: "wangp_state_unknown" } });
    removeFromQueue(frame.id);
  }
}

export async function runMaskGpuTask<T>(work: () => Promise<T>): Promise<T> {
  if (state.easyMediaMaskRunning || state.easyMediaPlanningRunning || (state.easyMediaGpuEnhancing ?? 0) > 0 || (state.easyMediaRunning ?? 0) > 0) throw new GpuBusyError("The GPU is busy. Wait for active generation, mask suggestions or prompt rewriting to finish, then try again.");
  state.easyMediaMaskRunning = true;
  try {
    await releaseGpuForGeneration({ jobId: `mask-${crypto.randomUUID()}` });
    return await work();
  } finally {
    state.easyMediaMaskRunning = false;
    processQueue();
  }
}

/**
 * Holds the GPU for a sequence draft on installs where the language model and
 * WanGP share it (identified by the unload-before-generation setting, or by
 * choosing WanGP's own engine). Renders wait until the draft finishes; a draft
 * is refused rather than queued when the GPU is already in use.
 */
export async function runPlanningGpuTask<T>(work: () => Promise<T>): Promise<T> {
  if (!(await isRuntimeControlEnabled())) return work();
  if (state.easyMediaMaskRunning || state.easyMediaPlanningRunning || (state.easyMediaRunning ?? 0) > 0 || (state.easyMediaEnhancing ?? 0) > 0) {
    throw new GpuBusyError("The GPU is busy with a render, a mask suggestion or another prompt request. Wait for it to finish, then draft again.");
  }
  state.easyMediaPlanningRunning = true;
  try {
    return await work();
  } finally {
    state.easyMediaPlanningRunning = false;
    for (const resume of state.easyMediaPlanningWaiters?.splice(0) ?? []) resume();
    processQueue();
  }
}

/**
 * Counts an enhancement as GPU work, waiting first for any sequence draft that holds the GPU.
 *
 * With `holdGpu` — WanGP's own engine, which a render would stop mid-answer to
 * free the card — the enhancement also reserves the GPU the way a draft does:
 * it is refused while a render or mask suggestion runs, and renders wait for it.
 */
export async function trackPromptEnhancement<T>(work: () => Promise<T>, options: { holdGpu?: boolean } = {}): Promise<T> {
  while (state.easyMediaPlanningRunning) await new Promise<void>((resolve) => { (state.easyMediaPlanningWaiters ??= []).push(resolve); });
  if (options.holdGpu && (state.easyMediaMaskRunning || (state.easyMediaRunning ?? 0) > 0)) throw new GpuBusyError("The GPU is busy with a render or a mask suggestion. Wait for it to finish, then enhance again.");
  state.easyMediaEnhancing = (state.easyMediaEnhancing ?? 0) + 1;
  if (options.holdGpu) state.easyMediaGpuEnhancing = (state.easyMediaGpuEnhancing ?? 0) + 1;
  try {
    return await work();
  } finally {
    state.easyMediaEnhancing = Math.max(0, (state.easyMediaEnhancing ?? 1) - 1);
    if (options.holdGpu) {
      state.easyMediaGpuEnhancing = Math.max(0, (state.easyMediaGpuEnhancing ?? 1) - 1);
      processQueue();
    }
  }
}

/** Whether a render, mask suggestion, draft or GPU-holding rewrite is using the card right now. */
export function isGpuBusy() {
  return Boolean(state.easyMediaMaskRunning || state.easyMediaPlanningRunning || (state.easyMediaGpuEnhancing ?? 0) > 0 || (state.easyMediaRunning ?? 0) > 0);
}

async function poll(jobId: string, wanGpJobId: string) {
  let consecutiveFailures = 0;
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, config.WANGP_CLIENT_MODE === "fake" ? 250 : 1500));
    const current = getJob(jobId);
    if (!current || current.status === "cancelled") return;
    let snapshot;
    try {
      snapshot = await getWanGpClient().getJob(wanGpJobId);
      consecutiveFailures = 0;
    } catch (error) {
      consecutiveFailures += 1;
      logger.warn({ event: "job.poll_failed", jobId, wanGpJobId, attempt: consecutiveFailures, error: errorDetails(error) }, "WanGP job poll failed");
      if (consecutiveFailures >= 3) throw new WanGpContactLostError(error instanceof Error ? error.message : "WanGP stopped answering status requests.");
      continue;
    }
    if (snapshot.status === "queued" || snapshot.status === "running") {
      const fallback = snapshot.status === "queued" ? "Waiting in WanGP queue" : "Running in WanGP";
      updateJob(jobId, { progressPercent: snapshot.progressPercent, statusMessage: current.status === "cancel_requested" ? "Cancelling in WanGP" : snapshot.statusMessage ?? fallback });
      continue;
    }
    if (snapshot.status === "cancelled") { updateJob(jobId, { status: "cancelled", statusMessage: "Cancelled" }); return; }
    if (snapshot.status === "failed") { updateJob(jobId, { status: "failed", statusMessage: "Generation failed", error: { message: snapshot.error ?? "WanGP generation failed." } }); return; }
    const outputIds = (snapshot.outputPaths ?? []).map((outputPath) => registerOutput({ path: outputPath, workflowType: current.workflowType, modelKey: current.modelKey, prompt: current.prompt, summary: current.summary }).id);
    if (current.batch && outputIds.length !== 1) {
      updateJob(jobId, { status: "failed", progressPercent: 100, statusMessage: "Unexpected number of images", outputIds, error: { message: `Expected one image for this frame, but WanGP returned ${outputIds.length}. Any returned images are in Outputs.`, code: "unexpected_output_count" } });
      logger.warn({ event: "job.output_count_mismatch", jobId, outputCount: outputIds.length }, "Sequence frame returned an unexpected number of images");
      return;
    }
    updateJob(jobId, { status: "completed", progressPercent: 100, statusMessage: "Completed", outputIds });
    logger.info({ event: "job.completed", jobId, outputCount: outputIds.length }, "Generation completed");
    return;
  }
}

export async function cancelRuntimeJob(jobId: string) {
  const job = getJob(jobId);
  if (!job) throw new Error("Job was not found.");
  if (job.status === "queued") {
    // A submission already on its way to WanGP is cancelled once WanGP answers it.
    if (submitting().has(jobId)) { updateJob(jobId, { status: "cancel_requested", statusMessage: "Cancellation requested" }); return; }
    updateJob(jobId, { status: "cancelled", statusMessage: "Cancelled before submission" });
    removeFromQueue(jobId);
    return;
  }
  if (job.status !== "running") throw new Error("Only active jobs can be cancelled.");
  updateJob(jobId, { status: "cancel_requested", statusMessage: "Cancellation requested" });
  if (job.wanGpJobId) await getWanGpClient().cancelJob(job.wanGpJobId);
  logger.info({ event: "job.cancel_requested", jobId }, "Generation cancellation requested");
}

export function retryRuntimeJob(jobId: string) {
  const job = getJob(jobId);
  const recipe = recipes().get(jobId);
  if (!job || !recipe) throw new Error("Job cannot be retried after the app restarts.");
  if (!(["failed", "cancelled"] as const).includes(job.status as "failed" | "cancelled")) throw new Error("Only failed or cancelled jobs can be retried.");
  assertCapacity(1);
  updateJob(jobId, { status: "queued", wanGpJobId: undefined, progressPercent: 0, statusMessage: "Waiting for GPU", error: undefined, outputIds: undefined });
  pushRecipe(recipe);
  logger.info({ event: "job.retried", jobId, batchId: job.batch?.id, frame: job.batch?.index }, "Generation job requeued");
  processQueue();
}

export function forgetRuntimeJobs(jobIds: string[]) {
  for (const jobId of jobIds) recipes().delete(jobId);
}

export function resetJobRunnerForTests() {
  state.easyMediaQueue = [];
  state.easyMediaRunning = 0;
  state.easyMediaRecipes = new Map();
  state.easyMediaMaskRunning = false;
  state.easyMediaPlanningRunning = false;
  state.easyMediaEnhancing = 0;
  state.easyMediaGpuEnhancing = 0;
  state.easyMediaPlanningWaiters = [];
  state.easyMediaActiveBatches = new Set();
  state.easyMediaSubmitting = new Set();
}
