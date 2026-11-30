import type { BotMcpServerEntry } from "@ella/contracts";
import { mcpServerNeedsSignIn } from "@ella/contracts";
import { useLingui } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { NativeActionButton } from "../components/native/native-action-button";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
} from "../components/settings/settings-group";
import { EllaButton } from "../components/ui/beui/ella-button";
import { errorText } from "../lib/api/user-error";
import { mobileTokens } from "../lib/appearance/appearance";
import { finishMcpSignIn, signInToMcpServer } from "../lib/integrations/mcp-oauth";
import { useSideInsets } from "../lib/layout/side-insets";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { rpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

type Change =
  | { kind: "connect"; name: string; endpoint: string }
  | { kind: "add"; serverId: string }
  | { kind: "remove"; serverId: string }
  | { kind: "signin"; serverId: string };

/** The MCP servers one bot reaches, and the ones it can start using. */
export default function BotMcpScreen() {
  const { t } = useLingui();
  const styles = useThemedStyles(createStyles);
  const sideInsets = useSideInsets();
  useScreenHeader({ title: t`MCP servers` });
  const { botId } = useLocalSearchParams<{ botId: string }>();
  const read = rpcQuery("mcp/servers/forBot", { botId });
  const query = useScreenQuery(read, { enabled: Boolean(botId) });
  const entries: BotMcpServerEntry[] = query.data?.servers ?? [];
  const inUse = entries.filter((entry) => entry.access !== "available");
  const available = entries.filter((entry) => entry.access === "available");
  const [endpoint, setEndpoint] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const change = useSave<Change>({
    save: async (ask, send) => {
      if (ask.kind === "connect") {
        const { signIn } = await send("mcp/servers/connect", {
          name: ask.name,
          endpoint: ask.endpoint,
          client: "mobile",
          botId,
          botOnly: true,
        });
        await finishMcpSignIn(send, signIn);
        return;
      }
      if (ask.kind === "add") {
        await send("mcp/assignments/approve", { botId, serverId: ask.serverId });
        return;
      }
      if (ask.kind === "remove") {
        await send("mcp/assignments/remove", { botId, serverId: ask.serverId });
        return;
      }
      await signInToMcpServer(send, ask.serverId);
    },
    stale: [read.queryKey],
    onSaved: (_saved, ask) => {
      if (ask.kind !== "connect") return;
      setEndpoint("");
      setName("");
    },
    onFailed: (err) => setError(errorText(err, t`Could not update MCP servers`)),
  });
  const shownError = error ?? (change.error ? errorText(change.error, t`Could not update`) : null);
  const busyKind = change.pending ? change.input?.kind : undefined;
  const busyServerId =
    change.input && "serverId" in change.input ? change.input.serverId : undefined;

  function connect() {
    const url = endpoint.trim();
    if (!url || change.pending) return;
    setError(null);
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      setError(t`Enter an HTTPS server URL like https://example.com/mcp`);
      return;
    }
    change.run({ kind: "connect", name: name.trim() || host, endpoint: url });
  }

  function accessLabel(entry: BotMcpServerEntry): string | null {
    if (entry.access === "all_bots") return t`All bots`;
    if (entry.access === "organization") return t`Organization`;
    return null;
  }

  return (
    <ScrollView
      style={sideInsets}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
    >
      {inUse.length > 0 ? (
        <SettingsGroup label={t`In this bot`}>
          {inUse.map((entry) => {
            const access = accessLabel(entry);
            const needsSignIn =
              entry.access !== "organization" && mcpServerNeedsSignIn(entry.server);
            return (
              <SettingsRow
                key={`${entry.access}:${entry.server.id}`}
                title={entry.server.name}
                detail={entry.server.endpoint ?? entry.server.command ?? undefined}
                value={access ?? undefined}
                trailing={
                  needsSignIn || entry.access === "bot" ? (
                    <>
                      {needsSignIn ? (
                        <NativeActionButton
                          size="compact"
                          fill={false}
                          prominence="secondary"
                          label={
                            entry.server.oauthStatus === "reconnect" ? t`Reconnect` : t`Sign in`
                          }
                          busy={busyKind === "signin" && busyServerId === entry.server.id}
                          disabled={change.pending}
                          onPress={() => {
                            setError(null);
                            change.run({ kind: "signin", serverId: entry.server.id });
                          }}
                        />
                      ) : null}
                      {entry.access === "bot" ? (
                        <NativeActionButton
                          size="compact"
                          fill={false}
                          prominence="plain"
                          accessibilityLabel={t`Stop using ${entry.server.name} in this bot`}
                          label={t`Remove`}
                          busy={busyKind === "remove" && busyServerId === entry.server.id}
                          disabled={change.pending}
                          onPress={() => {
                            setError(null);
                            change.run({ kind: "remove", serverId: entry.server.id });
                          }}
                        />
                      ) : null}
                    </>
                  ) : (
                    <Text style={styles.badge}>{access}</Text>
                  )
                }
              />
            );
          })}
        </SettingsGroup>
      ) : (
        <Text style={styles.empty}>{t`This bot uses no MCP servers yet.`}</Text>
      )}

      <SettingsGroup label={t`Add server`}>
        <SettingsInputRow
          placeholder="https://example.com/mcp"
          accessibilityLabel={t`Server URL`}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          value={endpoint}
          editable={!change.pending}
          onChangeText={setEndpoint}
        />
        <SettingsInputRow
          placeholder={t`Name (optional)`}
          accessibilityLabel={t`Server name`}
          value={name}
          editable={!change.pending}
          onChangeText={setName}
        />
        <EllaButton
          label={busyKind === "connect" ? t`Connecting…` : t`Connect`}
          onPress={connect}
          disabled={!endpoint.trim() || change.pending}
          loading={busyKind === "connect"}
          fullWidth
          style={styles.action}
        />
      </SettingsGroup>

      {available.length > 0 ? (
        <SettingsGroup label={t`Available in this space`}>
          {available.map((entry) => (
            <SettingsRow
              key={entry.server.id}
              title={entry.server.name}
              detail={entry.server.endpoint ?? entry.server.command ?? entry.server.slug}
              trailing={
                <NativeActionButton
                  size="compact"
                  fill={false}
                  prominence="secondary"
                  label={t`Add`}
                  busy={busyKind === "add" && busyServerId === entry.server.id}
                  disabled={change.pending}
                  onPress={() => {
                    setError(null);
                    change.run({ kind: "add", serverId: entry.server.id });
                  }}
                />
              }
            />
          ))}
        </SettingsGroup>
      ) : null}

      {query.error && !query.isFetching ? (
        <Text style={styles.error}>{errorText(query.error, t`Could not load MCP servers`)}</Text>
      ) : null}
      {shownError ? (
        <Text style={styles.error} role="alert">
          {shownError}
        </Text>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    content: { padding: 16, paddingBottom: 40, gap: 18 },
    action: { margin: 8 },
    badge: { color: native.tertiaryLabel, fontSize: 13 },
    empty: { color: native.secondaryLabel, fontSize: 15, paddingHorizontal: 16 },
    error: { color: mobileTokens().destructive, fontSize: 15, paddingHorizontal: 16 },
  });
}
