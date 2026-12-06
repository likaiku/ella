import { MenuView } from "@expo/ui/community/menu";
import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { LoadFailure } from "../../components/ui/load-failure";
import { errorText } from "../../lib/api/user-error";
import { mobileTokens } from "../../lib/appearance/appearance";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useResolvedAppearance, useThemedStyles } from "../../lib/native/native";
import { useScreenHeader } from "../../lib/navigation/screen-header";
import { queryClient, targetRpcQuery, useSave } from "../../lib/query/query";
import { settingsTarget } from "../../lib/query/settings-target";

const middleDot = String.fromCodePoint(0xb7);

type PendingApproval = {
  id: string;
  executionId: string;
  summary: string;
  requestDigest: string;
  riskLevel: string;
  decisionNote: string | null;
};

function runStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return t`Queued`;
    case "running":
      return t`Running`;
    case "waiting_approval":
      return t`Waiting for approval`;
    case "paused":
      return t`Paused`;
    case "cancelling":
      return t`Cancelling`;
    case "cancelled":
      return t`Cancelled`;
    case "succeeded":
      return t`Succeeded`;
    case "failed":
      return t`Failed`;
    default:
      return status;
  }
}

function riskLabel(value: string): string {
  switch (value) {
    case "READ_ONLY":
      return t`Read only`;
    case "LOW_RISK_WRITE":
      return t`Low-risk write`;
    case "HIGH_RISK_WRITE":
      return t`High-risk write`;
    case "FINANCIAL":
      return t`Financial`;
    case "EXTERNAL_COMMUNICATION":
      return t`External communication`;
    default:
      return value;
  }
}

/**
 * One Space's workflow runs and the approvals waiting on them. Reading is the same for everyone
 * the server lets see the Space; deciding needs the approval permission the server already checks.
 */
export default function Workflows() {
  const { spaceId } = useLocalSearchParams<{ spaceId?: string }>();
  const target = useMemo(() => settingsTarget(spaceId), [spaceId]);
  const { i18n } = useLingui();
  const colorScheme = useResolvedAppearance();
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const runsRead = targetRpcQuery(target, "workflows/executions");
  const approvalsRead = targetRpcQuery(target, "workflows/pendingApprovals");
  const runs = useQuery(runsRead, queryClient);
  const approvals = useQuery(approvalsRead, queryClient);
  const decide = useSave({
    target,
    save: (input: { approval: PendingApproval; decision: "approve" | "reject" }, send) =>
      send("workflows/decide", {
        approvalId: input.approval.id,
        decision: input.decision,
        presentedDigest: input.approval.requestDigest,
      }),
    stale: [approvalsRead.queryKey, runsRead.queryKey],
  });
  const loadError = runs.error
    ? errorText(runs.error, t`Something went wrong. Try again.`)
    : approvals.error
      ? errorText(approvals.error, t`Something went wrong. Try again.`)
      : null;
  const failure = decide.error
    ? errorText(decide.error, t`Could not save that decision`)
    : loadError;

  const { refetch: refetchRuns } = runs;
  const { refetch: refetchApprovals } = approvals;
  useFocusEffect(
    useCallback(() => {
      void refetchRuns();
      void refetchApprovals();
    }, [refetchRuns, refetchApprovals]),
  );

  useScreenHeader({ title: t`Workflows` });

  const time = (value: string | null) =>
    value
      ? new Intl.DateTimeFormat(i18n.locale || undefined, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(new Date(value))
      : "";

  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView
        style={sideInsets}
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
      >
        {failure && !runs.data && !approvals.data ? (
          <LoadFailure
            message={failure}
            onRetry={() => {
              if (decide.error) decide.reset();
              void queryClient.resetQueries({ queryKey: runsRead.queryKey });
              void queryClient.resetQueries({ queryKey: approvalsRead.queryKey });
            }}
          />
        ) : failure ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {failure}
          </Text>
        ) : null}
        <SettingsGroup label={t`Pending approvals`}>
          {(approvals.data ?? []).map((approval) =>
            approval.requestDigest ? (
              <MenuView
                key={approval.id}
                actions={[
                  { id: "approve", title: t`Approve` },
                  {
                    id: "reject",
                    title: t`Reject`,
                    attributes: { destructive: true },
                  },
                ]}
                colorScheme={colorScheme}
                onPressAction={(event) => {
                  const action = event.nativeEvent.event;
                  if (action !== "approve" && action !== "reject") return;
                  decide.run({ approval, decision: action });
                }}
                title={approval.summary}
              >
                <SettingsRow
                  accessible
                  accessibilityRole="button"
                  dimmed={decide.pending}
                  title={approval.summary}
                  detail={riskLabel(approval.riskLevel)}
                />
              </MenuView>
            ) : (
              <SettingsRow
                key={approval.id}
                title={approval.summary}
                detail={riskLabel(approval.riskLevel)}
              />
            ),
          )}
        </SettingsGroup>
        <SettingsGroup label={t`Recent runs`}>
          {(runs.data ?? []).map((run) => (
            <SettingsRow
              key={run.id}
              title={run.workflowName}
              detail={`${runStatusLabel(run.status)}${time(run.startedAt) ? ` ${middleDot} ${time(run.startedAt)}` : ""}`}
            />
          ))}
        </SettingsGroup>
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { width: "100%", padding: 20, gap: 24, paddingBottom: 40 },
    error: { color: tokens.destructive, fontSize: 14 },
  });
}
