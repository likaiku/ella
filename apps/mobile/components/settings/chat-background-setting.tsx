import { CHAT_BACKGROUND_TYPES } from "@ella/chat-ui/chat-background";
import { useLingui } from "@lingui/react/macro";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Alert } from "react-native";
import { currentSessionGeneration } from "../../lib/api/session";
import {
  chatBackground,
  chatBackgroundScope,
  InvalidChatBackgroundFile,
  removeChatBackgroundFile,
} from "../../lib/preferences/chat-background";
import { useSave } from "../../lib/query/query";
import { ACCOUNT_SETTINGS } from "../../lib/query/settings-target";
import { SettingsRow } from "./settings-group";

export function ChatBackgroundSetting({ userId }: { userId: string }) {
  const { t } = useLingui();
  const title = t`Chat background`;
  const scope = chatBackgroundScope(userId);
  const session = currentSessionGeneration();
  const { background, loading, saving } = chatBackground.useBackground(scope);
  const save = useSave({
    target: ACCOUNT_SETTINGS,
    async save(action: "library" | "file" | "remove") {
      if (!scope || session !== currentSessionGeneration()) return;
      if (action === "remove") {
        try {
          await chatBackground.save(scope, null);
        } catch {
          throw new Error(t`Could not restore default chat background.`);
        }
        return;
      }

      const result = await (action === "library"
        ? ImagePicker.launchImageLibraryAsync({
            mediaTypes: ["images", "videos"],
            preferredAssetRepresentationMode:
              ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
            quality: 0.9,
            videoExportPreset: ImagePicker.VideoExportPreset.H264_1280x720,
          })
        : DocumentPicker.getDocumentAsync({
            type: CHAT_BACKGROUND_TYPES,
            copyToCacheDirectory: true,
          })
      ).catch(() => {
        throw new Error(t`Could not open file picker.`);
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const file = new File(asset.uri);
      try {
        if (session !== currentSessionGeneration() || chatBackgroundScope(userId) !== scope) return;
        await chatBackground.save(scope, {
          uri: asset.uri,
          name: file.name,
          mimeType: asset.mimeType,
        });
      } catch (error) {
        throw new Error(
          error instanceof InvalidChatBackgroundFile
            ? t`Choose a JPG, PNG, WebP, or MP4 file up to 50 MB.`
            : t`Could not save chat background.`,
        );
      } finally {
        if (file.uri.startsWith(Paths.cache.uri)) await removeChatBackgroundFile(file);
      }
    },
    onFailed: (error) => Alert.alert(title, error.message),
  });

  const choose = () =>
    Alert.alert(title, undefined, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Photo library`, onPress: () => save.run("library") },
      { text: t`Choose file`, onPress: () => save.run("file") },
    ]);

  return (
    <SettingsRow
      accessibilityRole="button"
      accessibilityLabel={title}
      chevron="right"
      disabled={loading || saving || save.pending}
      title={title}
      value={background ? (background.kind === "video" ? t`Video` : t`Image`) : undefined}
      onPress={() => {
        if (!background) {
          choose();
          return;
        }
        Alert.alert(title, undefined, [
          { text: t`Cancel`, style: "cancel" },
          { text: t`Change`, onPress: choose },
          { text: t`Restore default`, onPress: () => save.run("remove") },
        ]);
      }}
    />
  );
}
