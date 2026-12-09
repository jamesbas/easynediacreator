"use client";

import { ArrowLeft, Ban, ExternalLink, ListOrdered, RotateCw, SlidersHorizontal, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { GenerationSummaryChips } from "@/components/ui/generation-summary";
import type { RuntimeJob, WorkflowType } from "@/lib/types";

const reuseRoutes: Record<WorkflowType, string> = {
  "image-create": "/create-image",
  "image-edit": "/edit-image",
  "video-create": "/create-video",
};

const isTerminal = (job: RuntimeJob) => ["completed", "failed", "cancelled"].includes(job.status);
type Entry = { kind: "job"; job: RuntimeJob } | { kind: "sequence"; batchId: string; frames: RuntimeJob[] };

/** Keeps the list's newest-first order while gathering each sequence's frames under one card. */
function groupJobs(jobs: RuntimeJob[]): Entry[] {
  const entries: Entry[] = [];
  const sequences = new Map<string, RuntimeJob[]>();
  for (const job of jobs) {
    if (!job.batch) { entries.push({ kind: "job", job }); continue; }
    const frames = sequences.get(job.batch.id);
    if (frames) { frames.push(job); continue; }
    const created = [job];
    sequences.set(job.batch.id, created);
    entries.push({ kind: "sequence", batchId: job.batch.id, frames: created });
  }
  for (const frames of sequences.values()) frames.sort((a, b) => (a.batch?.index ?? 0) - (b.batch?.index ?? 0));
  return entries;
}

export function JobsList({ batchId }: { batchId?: string }) {
  const [jobs, setJobs] = useState<RuntimeJob[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/jobs", { cache: "no-store" });
        const data = await response.json();
        if (active) { setJobs(data.jobs ?? []); setLoaded(true); }
      } catch {
        if (active) setError("Jobs could not be loaded.");
      }
    };
    void load();
    const timer = window.setInterval(load, 1200);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  if (error) return <p role="alert" className="text-[var(--accent)]">{error}</p>;
  const clearButton = jobs.some(isTerminal) && <div className="flex justify-end"><button type="button" onClick={async () => {
    const response = await fetch("/api/jobs", { method: "DELETE" });
    const data = await response.json();
    if (response.ok) setJobs(data.jobs ?? []);
    else setError(data.error ?? "Finished jobs could not be cleared.");
  }} className="inline-flex min-h-10 items-center gap-2 rounded-md border border-[var(--line)] px-3 text-sm font-bold hover:bg-[#f7e1dc]"><Trash2 size={15} />Clear finished</button></div>;

  if (batchId) {
    const frames = jobs.filter((job) => job.batch?.id === batchId).sort((a, b) => (a.batch?.index ?? 0) - (b.batch?.index ?? 0));
    const back = <Link href="/jobs" className="inline-flex items-center gap-2 text-sm font-bold"><ArrowLeft size={15} />All jobs</Link>;
    if (!frames.length) return <div className="space-y-4">{back}<div className="border border-dashed border-[#aeb5ac] bg-[var(--surface)] p-12 text-center text-[var(--muted)]">{loaded ? "This sequence is no longer listed. It may have been cleared, or the app restarted." : "Loading sequence..."}</div></div>;
    return <div className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3">{back}{clearButton}</div><SequenceCard batchId={batchId} frames={frames} focused /></div>;
  }

  if (!jobs.length) return <div className="border border-dashed border-[#aeb5ac] bg-[var(--surface)] p-12 text-center text-[var(--muted)]">The GPU queue is clear.</div>;
  return (
    <div className="space-y-3">
      {clearButton}
      {groupJobs(jobs).map((entry) => entry.kind === "job" ? <JobCard key={entry.job.id} job={entry.job} /> : <SequenceCard key={entry.batchId} batchId={entry.batchId} frames={entry.frames} />)}
    </div>
  );
}

function SequenceCard({ batchId, frames, focused = false }: { batchId: string; frames: RuntimeJob[]; focused?: boolean }) {
  const total = frames[0]?.batch?.total ?? frames.length;
  const completed = frames.filter((job) => job.status === "completed").length;
  const active = frames.some((job) => !isTerminal(job));
  const problems = frames.filter((job) => job.status === "failed" || job.status === "cancelled").length;
  const status = active ? (frames.some((job) => job.status === "running" || job.status === "cancel_requested") ? "running" : "queued") : problems ? "finished" : "completed";
  return <section aria-label="Image sequence" className="border border-[var(--line)] bg-[#f6f5f0] p-3 sm:p-4">
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ListOrdered size={17} aria-hidden="true" />
        <h2 className="font-bold">Image sequence</h2>
        <span className={`rounded-sm px-2 py-1 font-mono text-[0.65rem] font-semibold uppercase ${status === "completed" ? "bg-[#dcece8] text-[var(--teal)]" : status === "finished" ? "bg-[#f7e1dc] text-[var(--accent)]" : "bg-[#f3e8c7] text-[#7d5a00]"}`}>{status}</span>
        <span className="text-sm text-[var(--muted)]">{completed} of {total} completed{problems ? ` · ${problems} need${problems === 1 ? "s" : ""} attention` : ""}</span>
      </div>
      {!focused && <Link href={`/jobs?batch=${batchId}`} className="text-sm font-bold">View sequence</Link>}
    </div>
    <div className="mb-3 h-2 overflow-hidden bg-[#e3e4de]"><div className="h-full bg-[var(--teal)] transition-[width]" style={{ width: `${(completed / Math.max(1, total)) * 100}%` }} /></div>
    <div className="space-y-2">{frames.map((job) => <JobCard key={job.id} job={job} />)}</div>
  </section>;
}

function JobCard({ job }: { job: RuntimeJob }) {
  const terminal = isTerminal(job);
  return <article className="border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5">
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Status status={job.status} />
          {job.batch && <span className="rounded-sm bg-[#e3e4de] px-2 py-1 font-mono text-[0.65rem] font-semibold">Frame {job.batch.index} of {job.batch.total}</span>}
          <span className="font-mono text-xs text-[var(--muted)]">{job.workflowType.replaceAll("-", " ")}</span>
          <time className="text-xs text-[var(--muted)]">{new Date(job.submittedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
        </div>
        <p className={`mt-3 font-semibold ${job.batch ? "line-clamp-3 break-words" : "truncate"}`}>{job.prompt}</p>
        <GenerationSummaryChips summary={job.summary} modelKey={job.modelKey} className="mt-2" />
        <p className="mt-1 text-sm text-[var(--muted)]">{job.statusMessage}</p>
      </div>
      {["queued", "running"].includes(job.status) && <button title="Cancel job" aria-label="Cancel job" className="grid size-10 shrink-0 place-items-center rounded-md border border-[var(--line)] hover:bg-[#f7e1dc]" onClick={() => fetch(`/api/jobs/${job.id}/cancel`, { method: "POST" })}><Ban size={17} /></button>}
    </div>
    {["queued", "running", "cancel_requested"].includes(job.status) && <div className="mt-4 h-2 overflow-hidden bg-[#e3e4de]"><div className="h-full bg-[var(--teal)] transition-[width]" style={{ width: `${job.progressPercent ?? 0}%` }} /></div>}
    {job.error && <details className="mt-3 text-sm text-[var(--accent)]"><summary className="cursor-pointer font-bold">Error details</summary><p className="mt-2">{job.error.message}</p></details>}
    {terminal && <div className="mt-3 flex flex-wrap items-center gap-4">
      {job.outputIds?.map((outputId, index) => <a key={outputId} href={`/api/assets/${outputId}/content`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-sm font-bold"><ExternalLink size={15} />{job.outputIds!.length > 1 ? `Open image ${index + 1}` : "Open image"}</a>)}
      <Link href={`${reuseRoutes[job.workflowType]}?fromJob=${job.id}`} className="inline-flex items-center gap-2 text-sm font-bold"><SlidersHorizontal size={15} />Reuse settings</Link>
      {["failed", "cancelled"].includes(job.status) && <RetryButton jobId={job.id} />}
    </div>}
  </article>;
}

function RetryButton({ jobId }: { jobId: string }) {
  const [message, setMessage] = useState("");
  return <span className="inline-flex items-center gap-2">
    <button onClick={async () => {
      setMessage("");
      const response = await fetch(`/api/jobs/${jobId}/retry`, { method: "POST" });
      if (!response.ok) setMessage((await response.json().catch(() => ({}))).error ?? "Job could not be retried.");
    }} className="inline-flex items-center gap-2 text-sm font-bold"><RotateCw size={15} />Retry</button>
    {message && <span role="alert" className="text-xs text-[var(--accent)]">{message}</span>}
  </span>;
}

function Status({ status }: { status: RuntimeJob["status"] }) {
  const terminal = status === "completed" ? "bg-[#dcece8] text-[var(--teal)]" : status === "failed" || status === "cancelled" ? "bg-[#f7e1dc] text-[var(--accent)]" : "bg-[#f3e8c7] text-[#7d5a00]";
  return <span className={`rounded-sm px-2 py-1 font-mono text-[0.65rem] font-semibold uppercase ${terminal}`}>{status.replace("_", " ")}</span>;
}
