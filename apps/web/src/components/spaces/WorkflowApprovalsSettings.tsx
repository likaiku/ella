import { Button, Textarea } from "@ella/ui-web";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { SettingsGroup, SettingsRow } from "../settings/SettingsRows";

type PendingApproval = {
  id: string;
  executionId: string;
  summary: string;
  requestDigest: string;
  riskLevel: string;
  decisionNote: string | null;
};

function ApprovalRow({ approval }: { approval: PendingApproval }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const [comment, setComment] = useState("");
  const decision = useSave({
    save: (input: { decision: "approve" | "reject" }, rpc) =>
      rpc.workflows.decide({
        approvalId: approval.id,
        decision: input.decision,
        presentedDigest: approval.requestDigest,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      }),
    stale: [queries.workflows.pendingApprovals.queryKey(), queries.workflows.nodes.key()],
  });
  return (
    <SettingsRow
      label={approval.summary}
      control={
        <div className="flex gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={decision.pending || !approval.requestDigest}
            onClick={() => decision.run({ decision: "reject" })}
          >
            <Trans>Reject</Trans>
          </Button>
          <Button
            size="sm"
            disabled={decision.pending || !approval.requestDigest}
            onClick={() => decision.run({ decision: "approve" })}
          >
            <Trans>Approve</Trans>
          </Button>
        </div>
      }
    >
      <p className="pt-1 text-body-sm text-muted-foreground">{approval.riskLevel}</p>
      <Textarea
        aria-label={t`Comment`}
        placeholder={t`Comment (optional)`}
        value={comment}
        maxLength={2_000}
        className="mt-2"
        onChange={(event) => setComment(event.target.value)}
      />
      {decision.error ? (
        <p role="alert" className="pt-2 text-body-sm text-destructive">
          {errorText(decision.error)}
        </p>
      ) : null}
    </SettingsRow>
  );
}

/** Workflow definitions and approvals in this space, loaded only when this section is opened. */
export function WorkflowApprovalsSettings() {
  const queries = useSpaceQueries();
  const workflows = useQuery(queries.workflows.list.queryOptions());
  const approvals = useQuery(queries.workflows.pendingApprovals.queryOptions());
  const pending = approvals.data ?? [];

  return (
    <SettingsGroup title={<Trans>Workflows</Trans>} data-testid="workflow-approvals">
      <SettingsRow
        label={<Trans>Definitions</Trans>}
        control={
          <span className="text-body-sm text-muted-foreground">{workflows.data?.length ?? 0}</span>
        }
      />
      {pending.map((approval) => (
        <ApprovalRow key={approval.id} approval={approval} />
      ))}
      {approvals.isSuccess && pending.length === 0 ? (
        <SettingsRow label={<Trans>Pending approvals</Trans>} control={<Trans>None</Trans>} />
      ) : null}
    </SettingsGroup>
  );
}
