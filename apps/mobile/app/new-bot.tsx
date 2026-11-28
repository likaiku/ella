import { BOT_NAME_MAX_LENGTH } from "@ella/contracts";
import { newBotId, suggestBotAvatar } from "@ella/core";
import { useLingui } from "@lingui/react/macro";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, BackHandler, ScrollView, Text, View } from "react-native";
import { BotAvatar } from "../components/bots/bot-avatar";
import { BotLookPicker } from "../components/bots/bot-look-picker";
import { NativeActionButton } from "../components/native/native-action-button";
import { cancelHeaderOptions } from "../components/native/sheet-header";
import { EllaInput } from "../components/ui/beui/ella-input";
import { selectedSpaceId } from "../lib/api/api";
import { errorText } from "../lib/api/user-error";
import type { InboxBotOutcome } from "../lib/inbox/create-inbox-bot";
import { askForModelBeforeFirstBot, createInboxBot } from "../lib/inbox/create-inbox-bot";
import { openChatFromInbox } from "../lib/inbox/inbox-changes";
import { useSideInsets } from "../lib/layout/side-insets";
import { useMobileTokens } from "../lib/native/native";
import { rpcQuery, targetRpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

type NewBotInput = Parameters<typeof createInboxBot>[0]["input"];

/** Names a new bot and picks its look before creating it, as web's New bot dialog does. */
export default function NewBot() {
  const sideInsets = useSideInsets();
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const router = useRouter();
  const params = useLocalSearchParams<{ spaceId?: string }>();
  const [name, setName] = useState("");
  const [id] = useState(newBotId);
  const [pickedColor, setPickedColor] = useState<string>();
  // Once the screen is gone, a creation still in flight must not open the chat.
  const gone = useRef(false);
  // Set with the Create tap: the header's Cancel can still be the one rendered before it.
  const started = useRef(false);
  // Create waits for the check made as the screen opened, so the model prompt shows once.
  const modelCheck = useRef<Promise<boolean>>(Promise.resolve(false));
  const trimmed = name.trim();
  // The Space the bot is created in, kept from the Create tap so a later switch leaves it shown.
  const tappedIn = useRef<string | undefined>(undefined);
  const createdIn = tappedIn.current ?? params.spaceId ?? selectedSpaceId() ?? undefined;
  const target = createdIn ? { scope: "space" as const, spaceId: createdIn } : undefined;
  const roster = target ? targetRpcQuery(target, "bots/list") : rpcQuery("bots/list");
  const bots = useScreenQuery(roster).data;
  const color = pickedColor ?? suggestBotAvatar(bots ?? []);
  const creation = useSave({
    // The bot's onboarding and focus prompt still reach its Space after another is selected.
    target,
    save: async (input: NewBotInput, send): Promise<InboxBotOutcome | "asked"> => {
      let outcome: InboxBotOutcome | "asked" | undefined;
      try {
        // That check is asking for a model and closing the screen.
        outcome = (await modelCheck.current)
          ? "asked"
          : await createInboxBot({
              input,
              openChat: (href) => {
                if (gone.current) return;
                router.dismiss();
                if (!openChatFromInbox(href)) router.push(href);
              },
              send,
              // The chat opens in the Space the bot was written to.
              spaceId: createdIn,
            });
        return outcome;
      } finally {
        // Cleared here, not in onFailed, which a save no longer shown skips.
        if (outcome !== "created") started.current = false;
        // A failed create is tried again in the Space selected then.
        if (outcome === undefined) tappedIn.current = undefined;
      }
    },
    // A model is needed first, or the account or space changed: nothing is left to do here.
    onSaved: (outcome) => {
      if (outcome === "needsModel" || outcome === "stale") router.back();
    },
    stale: [roster.queryKey],
    closesScreen: true,
  });
  const pending = creation.pending;
  const failure = creation.error;
  const error = failure ? errorText(failure, t`Could not create bot`) : null;

  // Create keeps focus after a failure, so speak it. A retry that fails again is a new Error.
  useEffect(() => {
    if (error) AccessibilityInfo.announceForAccessibility(error);
  }, [failure, error]);

  useEffect(() => {
    gone.current = false;
    // A first bot needs a model; ask before the form is filled in rather than after.
    // The same Space Create would ask about, so both open the same model settings.
    modelCheck.current = askForModelBeforeFirstBot(
      params.spaceId ?? selectedSpaceId() ?? undefined,
      () => !gone.current,
    );
    void modelCheck.current.then((asked) => {
      if (asked && !gone.current) router.back();
    });
    return () => {
      gone.current = true;
    };
  }, [params.spaceId, router]);

  // Android's Back would close the screen mid-create, like the Cancel it replaces.
  useEffect(() => {
    if (!pending) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => subscription.remove();
  }, [pending]);

  function create() {
    if (!trimmed) return;
    started.current = true;
    tappedIn.current = createdIn;
    creation.run({ name: trimmed, id, ...(pickedColor ? { color: pickedColor } : {}) });
  }

  return (
    <>
      <Stack.Screen
        options={{
          ...cancelHeaderOptions(t`Cancel`, () => {
            if (!started.current) router.back();
          }),
          gestureEnabled: !pending,
        }}
      />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        style={[{ flex: 1, backgroundColor: tokens.background }, sideInsets]}
        contentContainerStyle={{ padding: 24 }}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ alignItems: "center", marginTop: 8, marginBottom: 24 }}>
          <BotAvatar color={color} identity={id} size={96} />
        </View>
        <EllaInput
          autoFocus
          accessibilityLabel={t`Name`}
          value={name}
          onChangeText={setName}
          maxLength={BOT_NAME_MAX_LENGTH}
          autoCapitalize="words"
          autoCorrect={false}
          editable={!pending}
          placeholder={t`Name your Bot`}
          placeholderTextColor={tokens.mutedForeground}
          returnKeyType="done"
          onSubmitEditing={create}
          classNames={{ field: "rounded-xl" }}
          style={{
            height: 56,
            color: tokens.foreground,
            fontSize: 22,
            fontWeight: "600",
            textAlign: "center",
            paddingHorizontal: 14,
          }}
        />
        <View style={{ marginTop: 24 }}>
          <BotLookPicker value={color} identity={id} disabled={pending} onChange={setPickedColor} />
        </View>
        {error ? (
          <Text accessibilityRole="alert" style={{ color: tokens.destructive, marginTop: 16 }}>
            {error}
          </Text>
        ) : null}
        <NativeActionButton
          fill
          label={pending ? t`Creating…` : t`Create`}
          disabled={!trimmed || pending}
          onPress={create}
          style={{ marginTop: 28, borderRadius: 28 }}
        />
      </ScrollView>
    </>
  );
}
