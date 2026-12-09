import { PageHeader } from "@/components/ui/page-header";
import { JobsList } from "@/components/jobs/jobs-list";

export const dynamic = "force-dynamic";
export default async function JobsPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  const { batch } = await searchParams;
  return <><PageHeader eyebrow="GPU Queue" title="Jobs" description="Follow queued and active work, inspect failures, or cancel a generation." /><JobsList batchId={typeof batch === "string" && batch ? batch : undefined} /></>;
}