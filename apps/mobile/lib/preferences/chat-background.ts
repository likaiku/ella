import type { ChatBackgroundKind } from "@ella/chat-ui/chat-background";
import { chatBackgroundFormat, createChatBackgroundStore } from "@ella/chat-ui/chat-background";
import { newClientId } from "@ella/core";
import { bestEffort } from "@ella/logging/best-effort";
import { Directory, File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { currentApiBase } from "../api/api";

type Background = { kind: ChatBackgroundKind; uri: string };

export type ChatBackgroundPick = { uri: string; name: string; mimeType?: string };

export class InvalidChatBackgroundFile extends Error {}

export function chatBackgroundScope(userId: string | undefined) {
  return userId ? JSON.stringify([currentApiBase(), userId]) : null;
}

// Encode the server and user together without collapsing distinct SecureStore keys.
function preferenceKey(scope: string) {
  return `chat-background.${encodeURIComponent(scope).replace(/[_!~*'()%]/g, (c) =>
    c === "%" ? "_" : `_${c.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;
}

function backgroundDirectory() {
  return new Directory(Paths.document, "chat-backgrounds");
}

function storedFile(name: string | null) {
  if (!name || !/^[a-z0-9-]+\.(jpg|png|webp|mp4)$/.test(name)) return null;
  return new File(backgroundDirectory(), name);
}

export function removeChatBackgroundFile(file: File | null) {
  return bestEffort(
    "delete unused chat background file",
    Promise.resolve().then(() => {
      if (file?.exists) file.delete();
    }),
  );
}

export const chatBackground = createChatBackgroundStore({
  async read(scope): Promise<Background | null> {
    const key = preferenceKey(scope);
    const background = await bestEffort(
      "read chat background",
      SecureStore.getItemAsync(key).then((name) => {
        const file = storedFile(name);
        if (!file?.exists) return null;
        return { kind: file.name.endsWith(".mp4") ? "video" : "image", uri: file.uri } as const;
      }),
    );
    return background ?? null;
  },
  async write(scope, pick: ChatBackgroundPick | null): Promise<Background | null> {
    const key = preferenceKey(scope);
    const previous = storedFile(await SecureStore.getItemAsync(key));
    if (!pick) {
      await SecureStore.deleteItemAsync(key);
      await removeChatBackgroundFile(previous);
      return null;
    }

    const source = new File(pick.uri);
    const size = source.size;
    const format = chatBackgroundFormat({ name: pick.name, size, type: pick.mimeType });
    if (!format) throw new InvalidChatBackgroundFile();
    const directory = backgroundDirectory();
    directory.create({ idempotent: true, intermediates: true });
    const file = new File(directory, `${newClientId()}.${format.extension}`);
    try {
      await source.copy(file);
      if (file.size !== size) throw new Error("Chat background copy did not finish");
      await SecureStore.setItemAsync(key, file.name);
    } catch (error) {
      await removeChatBackgroundFile(file);
      throw error;
    }
    await removeChatBackgroundFile(previous);
    return { kind: format.kind, uri: file.uri };
  },
});
