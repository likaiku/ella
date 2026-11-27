import { isEmptyBotMemory } from "@ella/contracts";
import { writeSaved } from "@ella/core/query";
import { useLingui } from "@lingui/react/macro";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { useMobileTokens } from "../../lib/native/native";
import { queryClient, rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { NativeSymbol } from "../native/native-symbol";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { Checkbox } from "../ui/beui/components/checkbox";
import { EllaButton, EllaIconButton } from "../ui/beui/ella-button";
import { EllaCard } from "../ui/beui/ella-card";
import { useTextEditDialog } from "./profile-edit-dialog";

/** A bot's open work, or its memory notes; each shows only once it has something. */
export function BotContextCards({ botId, section }: { botId: string; section: "work" | "memory" }) {
  const { t } = useLingui();
  const router = useRouter();
  const tokens = useMobileTokens();
  const [allWork, setAllWork] = useState(false);
  const [allDocs, setAllDocs] = useState(false);
  // Read again on return, so an edited or deleted note shows its saved state.
  const workRead = rpcQuery("scratchpad/list", { botId });
  const workQuery = useScreenQuery(workRead, {
    enabled: section === "work",
    onForeground: false,
  });
  const docsQuery = useScreenQuery(rpcQuery("memory/list", { botId, scope: "bot" }), {
    enabled: section === "memory",
    onForeground: false,
  });
  const work = (section === "work" && workQuery.data) || [];
  const docs = useMemo(
    () =>
      (section === "memory" ? (docsQuery.data ?? []) : []).filter((doc) => !isEmptyBotMemory(doc)),
    [section, docsQuery.data],
  );
  const change = useSave({
    save: async (
      action: { kind: "create"; title: string } | { kind: "complete"; itemId: string },
      send,
    ) => {
      if (action.kind === "create") {
        const item = await send("scratchpad/create", { botId, title: action.title });
        await writeSaved(queryClient, workRead.queryKey, (items) => [item, ...(items ?? [])]);
      } else {
        await send("scratchpad/update", { itemId: action.itemId, status: "done" });
        await writeSaved(queryClient, workRead.queryKey, (items) =>
          (items ?? []).filter((entry) => entry.id !== action.itemId),
        );
      }
    },
  });
  // A failed add or complete is not shown again on return, as the lists are read again then.
  const { reset } = change;
  useFocusEffect(useCallback(() => reset(), [reset]));
  const busy = change.pending;
  const readError = section === "work" ? workQuery.error : docsQuery.error;
  const failure = change.error ?? readError;
  const error = failure ? errorText(failure) : null;
  const addWork = useTextEditDialog(t`Add open work`, 200);
  function createWork(title: string) {
    if (title && !busy) change.run({ kind: "create", title });
  }
  const heading = { color: tokens.mutedForeground, fontSize: 12, fontWeight: "500" as const };
  return (
    <>
      {work.length ? (
        <View style={{ marginTop: 24 }}>
          <View
            style={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 8,
              paddingEnd: 16,
            }}
          >
            <Text accessibilityRole="header" style={heading}>
              {t`Open work`}
            </Text>
            <EllaIconButton
              accessibilityLabel={t`Add open work`}
              icon={
                <NativeSymbol ios="plus" android="add" size={18} color={tokens.mutedForeground} />
              }
              onPress={() => addWork.ask("", createWork)}
            />
          </View>
          <EllaCard tone="muted" style={{ padding: 16, gap: 12 }}>
            {(allWork ? work : work.slice(0, 5)).map((item) => (
              <View
                key={item.id}
                style={{ minHeight: 44, flexDirection: "row", gap: 12, alignItems: "center" }}
              >
                <Checkbox
                  accessibilityLabel={`${t`Complete`} ${item.title}`}
                  checked={false}
                  disabled={busy}
                  onCheckedChange={() => change.run({ kind: "complete", itemId: item.id })}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: tokens.foreground, fontSize: 14 }}>{item.title}</Text>
                  {item.notes ? (
                    <Text style={{ color: tokens.mutedForeground, fontSize: 12, marginTop: 4 }}>
                      {item.notes}
                    </Text>
                  ) : null}
                </View>
              </View>
            ))}
            {!allWork && work.length > 5 ? (
              <EllaButton
                variant="ghost"
                label={t`Show more`}
                onPress={() => setAllWork(true)}
                style={{ minHeight: 44, alignSelf: "center" }}
              />
            ) : null}
          </EllaCard>
        </View>
      ) : null}
      {addWork.dialog}
      {docs.length ? (
        <View style={{ marginTop: section === "memory" ? 0 : 24 }}>
          <SettingsGroup label={t`Memory`}>
            {(allDocs ? docs : docs.slice(0, 5)).map((doc) => (
              <SettingsRow
                key={doc.id}
                accessibilityRole="button"
                title={doc.path}
                chevron="right"
                onPress={() =>
                  router.push({ pathname: "/memory-note", params: { id: doc.id, botId } })
                }
              />
            ))}
            {!allDocs && docs.length > 5 ? (
              <SettingsRow
                key="show-more"
                accessibilityRole="button"
                title={t`Show more`}
                dimmed
                onPress={() => setAllDocs(true)}
              />
            ) : null}
          </SettingsGroup>
        </View>
      ) : null}
      {error ? <Text style={{ color: tokens.destructive, marginTop: 16 }}>{error}</Text> : null}
    </>
  );
}
