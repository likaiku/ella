import type { Connection, ConnectionCatalogItem, RpcOutput } from "@ella/contracts";
import { CONNECTION_LABEL_MAX_LENGTH } from "@ella/contracts";
import { appToolLabel, catalogItemKey } from "@ella/core";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Dispatch, SetStateAction } from "react";
import { Text, View } from "react-native";
import { useThemedStyles } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { EllaButton } from "../ui/beui/ella-button";
import { EllaCard } from "../ui/beui/ella-card";
import { EllaInput } from "../ui/beui/ella-input";
import { EllaLoader } from "../ui/beui/ella-loader";
import { Chevron } from "../ui/row-accessories";
import { ConnectorIcon } from "./connector-icon";
import { createIntegrationsStyles, LOGO_SIZE } from "./integrations-styles";

export type ConnectionTool = RpcOutput<"connections/tools">[number];

/** One connected app: its accounts, their labels, and the tools it gives bots. */
export function IntegrationDetail({
  item,
  accounts,
  pending,
  labelDrafts,
  setLabelDrafts,
  tools,
  toolsLoading,
  toolsOpen,
  setToolsOpen,
  onBack,
  onUninstall,
  onRename,
  onRevoke,
  onConnect,
  onOpenChatApp,
}: {
  item: ConnectionCatalogItem;
  accounts: Connection[];
  pending: string | null;
  labelDrafts: Record<string, string>;
  setLabelDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  tools: ConnectionTool[];
  toolsLoading: boolean;
  toolsOpen: boolean;
  setToolsOpen: Dispatch<SetStateAction<boolean>>;
  onBack: () => void;
  onUninstall: () => void;
  onRename: (row: Connection) => void;
  onRevoke: (row: Connection) => void;
  onConnect: () => void;
  onOpenChatApp: () => void;
}) {
  const styles = useThemedStyles(createIntegrationsStyles);
  const { t } = useLingui();
  const key = catalogItemKey(item);
  const connecting = pending === key;
  const uninstalling = pending === `uninstall:${key}`;
  const toolCount = tools.length;

  return (
    <View style={styles.detail}>
      <View style={styles.detailHeader}>
        <View style={styles.detailTitleRow}>
          <EllaButton
            label={t`Back`}
            variant="ghost"
            size="sm"
            onPress={onBack}
            style={styles.backButton}
          />
          <ConnectorIcon logo={item.logo} name={item.name} size={LOGO_SIZE} />
          <Text numberOfLines={1} style={styles.detailTitle}>
            {item.name}
          </Text>
        </View>
        <NativeActionButton
          accessibilityLabel={t`Uninstall`}
          disabled={uninstalling || connecting}
          fill={false}
          label={uninstalling ? t`Working…` : t`Uninstall`}
          onPress={onUninstall}
          prominence="destructive"
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.section}>{t`Accounts`}</Text>
        {accounts.map((row) => (
          <View key={row.id} style={styles.accountRow}>
            <EllaInput
              value={labelDrafts[row.id] ?? row.displayName}
              maxLength={CONNECTION_LABEL_MAX_LENGTH}
              onChangeText={(value) =>
                setLabelDrafts((current) => ({ ...current, [row.id]: value }))
              }
              onEndEditing={() => onRename(row)}
              accessibilityLabel={t`Account label`}
              classNames={{ field: "rounded-lg" }}
              containerStyle={{ flex: 1, minWidth: 0 }}
              style={styles.accountLabel}
            />
            <NativeActionButton
              accessibilityLabel={t`Remove ${ph({ name: row.displayName })}`}
              disabled={pending === row.id || uninstalling}
              fill={false}
              label={pending === row.id ? t`Working…` : t`Remove`}
              onPress={() => onRevoke(row)}
              prominence="destructive"
            />
          </View>
        ))}
        <NativeActionButton
          accessibilityLabel={t`Add another ${ph({ name: item.name })}`}
          disabled={connecting || uninstalling}
          label={connecting ? t`Working…` : t`Add another`}
          onPress={onConnect}
          prominence="secondary"
        />
      </View>

      <View style={styles.card}>
        <EllaCard
          tone="plain"
          accessibilityRole="button"
          accessibilityLabel={
            toolsLoading
              ? t`Tools`
              : toolCount === 1
                ? t`1 tool`
                : t`${ph({ count: toolCount })} tools`
          }
          accessibilityState={{ expanded: toolsOpen }}
          onPress={() => setToolsOpen((open) => !open)}
          style={styles.toolsToggle}
        >
          <Text style={styles.title}>
            {toolsLoading
              ? t`Tools`
              : toolCount === 1
                ? t`1 tool`
                : t`${ph({ count: toolCount })} tools`}
          </Text>
          <Chevron expanded={toolsOpen} />
        </EllaCard>
        {toolsOpen ? (
          <View style={styles.toolsBody}>
            {toolsLoading ? (
              <EllaLoader label={t`Loading tools…`} />
            ) : tools.length === 0 ? (
              <Text style={styles.secondary}>{t`No tools available.`}</Text>
            ) : (
              tools.map((tool) => (
                <Text key={tool.name} style={styles.toolName}>
                  {appToolLabel(tool.name, item.slug)}
                </Text>
              ))
            )}
          </View>
        ) : null}
      </View>
      {item.chatApp ? (
        <EllaButton
          label={t`Chat from ${ph({ name: item.name })}`}
          variant="ghost"
          size="sm"
          onPress={onOpenChatApp}
          style={{ alignSelf: "flex-start" }}
        />
      ) : null}
    </View>
  );
}
