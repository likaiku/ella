import type { JobPublisher } from "@ella/adapter-kit";

let boundEnqueueIn: Pick<JobPublisher, "enqueueIn"> | null = null;

/** Composition root wires the same job publisher used for workflow scheduling. */
export function bindWorkflowRunTerminalJobs(jobs: Pick<JobPublisher, "enqueueIn">): void {
  boundEnqueueIn = jobs;
}

export function workflowRunTerminalJobs(): Pick<JobPublisher, "enqueueIn"> | null {
  return boundEnqueueIn;
}
