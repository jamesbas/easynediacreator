import type { JobRequestSnapshot } from "@/lib/requests";
import type { GenerationSummary, JobBatch, JobStatus, RuntimeJob, WorkflowType } from "@/lib/types";

const transitions: Record<JobStatus, JobStatus[]> = {
  draft: ["queued"], queued: ["running", "cancel_requested", "cancelled", "failed"], running: ["completed", "failed", "cancel_requested", "cancelled"],
  cancel_requested: ["cancelled", "completed", "failed"], completed: [], failed: ["queued"], cancelled: ["queued"],
};
const TERMINAL: JobStatus[] = ["completed", "failed", "cancelled"];
export function isTerminalJob(job: Pick<RuntimeJob, "status">) { return TERMINAL.includes(job.status); }

const globalJobs = globalThis as unknown as { easyMediaJobs?: Map<string, RuntimeJob> };
function store() { globalJobs.easyMediaJobs ??= new Map(); return globalJobs.easyMediaJobs; }

export type NewJobInput = { workflowType: WorkflowType; modelKey: string; prompt: string; requestSnapshot: JobRequestSnapshot; summary?: GenerationSummary; batch?: JobBatch };

export function createJob(input: NewJobInput) {
  const now = new Date().toISOString();
  const job: RuntimeJob = { id: crypto.randomUUID(), ...input, status: "queued", submittedAt: now, updatedAt: now, progressPercent: 0, statusMessage: "Waiting for GPU" };
  store().set(job.id, job);
  return job;
}

export function getJob(id: string) { return store().get(id); }
export function listJobs() { return [...store().values()].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || (a.batch?.index ?? 0) - (b.batch?.index ?? 0)); }
export function listBatchJobs(batchId: string) { return [...store().values()].filter((job) => job.batch?.id === batchId).sort((a, b) => (a.batch?.index ?? 0) - (b.batch?.index ?? 0)); }

/** A sequence is cleared as a unit, and only once every frame in it has finished. */
export function clearFinishedJobs() {
  const activeBatches = new Set([...store().values()].filter((job) => job.batch && !isTerminalJob(job)).map((job) => job.batch!.id));
  const removed: string[] = [];
  for (const [id, job] of store()) {
    if (isTerminalJob(job) && !(job.batch && activeBatches.has(job.batch.id))) { store().delete(id); removed.push(id); }
  }
  return removed;
}
export function updateJob(id: string, patch: Partial<Omit<RuntimeJob, "id" | "status">> & { status?: JobStatus }) {
  const current = getJob(id);
  if (!current) throw new Error("Job was not found.");
  if (patch.status && patch.status !== current.status && !transitions[current.status].includes(patch.status)) throw new Error(`Invalid job transition: ${current.status} to ${patch.status}`);
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  store().set(id, next);
  return next;
}

export function resetJobsForTests() { store().clear(); }