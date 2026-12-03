import { mcpHealthCondition, mcpLastSuccessfulCheck } from "@ella/contracts";
import { connectionHealthLabel, formatConnectionCheckTime } from "@ella/i18n/connection-health";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, ScrollView, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { SettingsGroup, SettingsRow } from "../../components/settings/settings-group";
import { LoadFailure } from "../../components/ui/load-failure";
import { useLiveStream } from "../../lib/api/roster-signals";
import { errorText } from "../../lib/api/user-error";
import { useSideInsets } from "../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../lib/native/native";
import { targetRpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";

/**
 * The organization's shared integrations, read-only: what is published and how its tools did.
 * Changing them is a desk task; a phone checks them.
 */
export default function OrganizationIntegrationsScreen() {
  const { t } = useLingui();
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  const { organizationId, integrationId } = useLocalSearchParams<{
    organizationId: string;
    integrationId?: string;
  }>();
  const list = targetRpcQuery(ACCOUNT_SETTINGS, "organizations/integrations/list", {
    organizationId,
  });
  const query = useScreenQuery(list, { enabled: Boolean(organizationId) });
  const detailRead = targetRpcQuery(ACCOUNT_SETTINGS, "organizations/integrations/get", {
    organizationId,
    id: integrationId ?? "",
  });
  const detail = useScreenQuery(detailRead, { enabled: Boolean(integrationId) });
  const healthRead = targetRpcQuery(ACCOUNT_SETTINGS, "organizations/integrations/health", {
    organizationId,
    hours: 24,
  });
  const health = useScreenQuery(healthRead, { enabled: Boolean(integrationId) });
  useLiveStream(useIsFocused());
  const statusLabel = (status: "pending" | "connected" | "disabled" | "error") =>
    status === "connected"
      ? t`Published`
      : status === "disabled"
        ? t`Disabled`
        : status === "error"
          ? t`Needs attention`
          : t`Not published`;
  if (integrationId) {
    const data = detail.data ?? null;
    const observation = health.data?.find((entry) => entry.integrationId === integrationId);
    const mcpHealth = observation?.mcpHealth ?? data?.mcpServer?.health;
    const condition = observation?.condition ?? mcpHealthCondition(mcpHealth);
    const lastSuccessAt = mcpLastSuccessfulCheck(mcpHealth);
    const window = observation?.window;
    return (
      <SafeAreaView edges={["bottom"]} style={styles.screen}>
        <ScrollView style={sideInsets} contentContainerStyle={styles.content}>
          {detail.error ? (
            <LoadFailure
              message={errorText(detail.error, t`Could not load this integration`)}
              onRetry={() => void detail.refetch()}
            />
          ) : !data ? (
            <ActivityIndicator color={native.secondaryLabel} />
          ) : (
            <>
              <SettingsGroup label={data.integration.name}>
                <SettingsRow title={t`Status`} value={statusLabel(data.integration.status)} />
                <SettingsRow
                  title={t`Server`}
                  value={data.mcpServer?.endpoint ?? t`Not configured`}
                />
                <SettingsRow title={t`Health`} value={connectionHealthLabel(condition)} />
                {lastSuccessAt ? (
                  <SettingsRow
                    title={t`Last successful check`}
                    value={formatConnectionCheckTime(lastSuccessAt)}
                  />
                ) : null}
                <SettingsRow
                  title={t`Credentials`}
                  value={
                    data.credentials.length === 0
                      ? t`None`
                      : t`${ph({ count: data.credentials.length })} added`
                  }
                />
                <SettingsRow
                  title={t`Tools`}
                  value={data.toolCount === null ? t`Not checked` : String(data.toolCount)}
                />
                <SettingsRow
                  title={t`Last used`}
                  value={data.lastUsedAt ? new Date(data.lastUsedAt).toLocaleString() : t`Never`}
                />
              </SettingsGroup>
              <SettingsGroup label={t`Last 24 hours`}>
                <SettingsRow title={t`Calls`} value={String(window?.calls ?? 0)} />
                <SettingsRow title={t`Failed`} value={String(window?.failed ?? 0)} />
                <SettingsRow title={t`Refused`} value={String(window?.denied ?? 0)} />
              </SettingsGroup>
              <SettingsGroup label={t`Agents`}>
                {data.mcpServer && data.mcpServer.assignments.length > 0 ? (
                  data.mcpServer.assignments.map((assignment) => (
                    <SettingsRow
                      key={assignment.botId}
                      title={t`Agent`}
                      value={assignment.allowAllTools ? t`All tools` : t`Selected tools`}
                    />
                  ))
                ) : (
                  <SettingsRow title={t`No agent uses it yet`} />
                )}
              </SettingsGroup>
            </>
          )}
        </ScrollView>
      </SafeAreaView>
    );
  }
  const integrations = query.data ?? null;
  return (
    <SafeAreaView edges={["bottom"]} style={styles.screen}>
      <ScrollView style={sideInsets} contentContainerStyle={styles.content}>
        {query.error && !query.isFetching ? (
          <LoadFailure
            message={errorText(query.error, t`Could not load integrations`)}
            onRetry={() => void query.refetch()}
          />
        ) : !integrations ? (
          <ActivityIndicator color={native.secondaryLabel} />
        ) : integrations.length === 0 ? (
          <SettingsGroup>
            <SettingsRow title={t`No integrations yet`} />
          </SettingsGroup>
        ) : (
          <SettingsGroup>
            {integrations.map((integration) => (
              <SettingsRow
                key={integration.id}
                accessibilityRole="button"
                chevron="right"
                title={integration.name}
                value={statusLabel(integration.status)}
                onPress={() =>
                  router.push({
                    pathname: "/organization-integrations",
                    params: { organizationId, integrationId: integration.id },
                  })
                }
              />
            ))}
          </SettingsGroup>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: String(native.groupedPage) },
    content: { padding: 16, gap: 24 },
  });
}
