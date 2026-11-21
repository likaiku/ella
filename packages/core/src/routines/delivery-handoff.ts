/** Pull request actions that start or refresh a review. A merged pull request does not. */
const REVIEW_ACTIONS = new Set(["opened", "reopened", "ready_for_review", "synchronize"]);

export type PullRequestHandoffTarget = {
  repositoryId: number;
  pullNumber: number;
  headSha: string | null;
};

/** The pull request a GitHub delivery should hand to a developer, or nothing for other events. */
export function pullRequestHandoffTarget(
  event: string,
  metadata: Record<string, string | number | boolean>,
): PullRequestHandoffTarget | null {
  if (event !== "pull_request" || metadata.merged === true) return null;
  if (typeof metadata.action !== "string" || !REVIEW_ACTIONS.has(metadata.action)) return null;
  if (typeof metadata.repositoryId !== "number" || typeof metadata.number !== "number") return null;
  return {
    repositoryId: metadata.repositoryId,
    pullNumber: metadata.number,
    headSha: typeof metadata.headSha === "string" ? metadata.headSha : null,
  };
}

export function deliveryHandoffInstructions(
  handoffs: readonly {
    id: string;
    repositoryId: number;
    pullNumber: number;
    checkCommand?: string | null;
  }[],
): string {
  if (handoffs.length === 0) return "";
  const lines = handoffs.map((handoff) => {
    const check = handoff.checkCommand?.trim();
    return `- handoff ${handoff.id}: repository ${handoff.repositoryId}, pull request ${handoff.pullNumber}${check ? `; check: ${check}` : ""}`;
  });
  return [
    "Delivery handoff. Follow the Code review skill: report Standards and Spec separately, and do not let one axis hide the other.",
    "File each problem to fix with delivery_finding, passing handoffId, title, and detail. That assigns a ticket to the developer bot.",
    "Record a finding you will not fix with delivery_unaddressed, passing handoffId, title, and reason. It is listed on the delivery page and does not wait on the developer.",
    "When a check is named, the developer runs that exact command on the computer. The ticket cannot be marked done until that command exits 0.",
    "When the review is finished, call delivery_close with handoffId. The delivery page is written after every fix ticket is done or closed.",
    "Do not merge, deploy, or change the server. Those stay on the owner's approval.",
    ...lines,
  ].join("\n");
}

export type DeliveryPageFinding = {
  title: string;
  detail: string;
  status: "done" | "closed" | "unaddressed";
};

/** A shell result counts only when it is the handoff's own command and it exited 0. */
export function shellPassesDeliveryCheck(
  checkCommand: string | null | undefined,
  command: string,
  exitCode: number,
): boolean {
  const expected = checkCommand?.trim() ?? "";
  return expected.length > 0 && exitCode === 0 && command.trim() === expected;
}

/** A private page: scope, what was fixed, how to accept it, and anything closed without a fix. */
export function deliveryPageSource(input: {
  repositoryId: number;
  pullNumber: number;
  headSha: string | null;
  findings: readonly DeliveryPageFinding[];
}): string {
  const report = {
    title: `Pull request ${input.pullNumber}`,
    summary: `Repository ${input.repositoryId}`,
    acceptance:
      "Read each done ticket and confirm the change. Merge and deploy only through the existing approval. This handoff does not merge or deploy.",
    scope: [
      { label: "Repository", value: String(input.repositoryId) },
      { label: "Pull request", value: String(input.pullNumber) },
      ...(input.headSha ? [{ label: "Head", value: input.headSha }] : []),
    ],
    changes: input.findings
      .filter((finding) => finding.status === "done")
      .map((finding) => ({
        title: finding.title,
        detail: finding.detail,
        status: { label: "Done", tone: "success" },
      })),
    leftovers: input.findings
      .filter((finding) => finding.status === "closed")
      .map((finding) => finding.title),
    unaddressed: input.findings
      .filter((finding) => finding.status === "unaddressed")
      .map((finding) => `${finding.title}: ${finding.detail}`),
  };
  return `const report = ${JSON.stringify(report)};
export default function DeliveryReport() {
  return (
    <Page title={report.title} summary={report.summary}>
      <Callout lead="Acceptance" tone="info">{report.acceptance}</Callout>
      <Section heading="Scope">
        <Properties items={report.scope} />
      </Section>
      <Section heading="Changes">
        {report.changes.length ? <Rows rows={report.changes} /> : <Text>No findings were filed.</Text>}
      </Section>
      <Section heading="Unaddressed">
        {report.unaddressed.length ? <BulletList items={report.unaddressed} /> : <Text>No finding was set aside.</Text>}
      </Section>
      <Section heading="Not fixed">
        {report.leftovers.length ? <BulletList items={report.leftovers} /> : <Text>Nothing was closed without a fix.</Text>}
      </Section>
    </Page>
  );
}
`;
}
