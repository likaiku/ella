import { encodeTerminalInput, encodeTerminalResize } from "@ella/contracts";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import type { ScrollViewInstance } from "react-native";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { keepTerminalTail, splitTerminalChunk } from "../../lib/computers/plain-terminal";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { EllaInput } from "../ui/beui/ella-input";

/** Keys a phone keyboard cannot send, as the bytes a shell reads them as. */
const SHELL_KEYS = [
  { label: "esc", keys: "\u001b" },
  { label: "tab", keys: "\t" },
  { label: "ctrl-c", keys: "\u0003" },
  { label: "←", keys: "\u001b[D" },
  { label: "↑", keys: "\u001b[A" },
  { label: "↓", keys: "\u001b[B" },
  { label: "→", keys: "\u001b[C" },
] as const;

/**
 * The bot computer's shell, as text. A phone cannot draw a terminal grid, so this shows the
 * output without its escape sequences and sends whole commands, which covers what people do
 * from a phone; a full-screen program needs the desktop.
 */
export function ComputerTerminal({ url, onReconnect }: { url: string; onReconnect: () => void }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [output, setOutput] = useState("");
  const [command, setCommand] = useState("");
  const [connected, setConnected] = useState(false);
  const scroll = useRef<ScrollViewInstance | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const carry = useRef("");
  const cols = Math.max(20, Math.floor((window.width - insets.left - insets.right - 24) / 7.2));

  useEffect(() => {
    const current = new WebSocket(url.replace(/^http/, "ws"), ["binary"]);
    current.binaryType = "arraybuffer";
    socket.current = current;
    const decoder = new TextDecoder();
    current.onopen = () => {
      setConnected(true);
    };
    current.onmessage = (event) => {
      const pieces = splitTerminalChunk(
        carry.current,
        decoder.decode(event.data as ArrayBuffer, { stream: true }),
      );
      carry.current = pieces.carry;
      if (pieces.text) setOutput((shown) => keepTerminalTail(shown + pieces.text));
    };
    current.onclose = () => setConnected(false);
    current.onerror = () => setConnected(false);
    return () => {
      socket.current = null;
      current.close();
    };
    // A reconnect re-reads the shell's URL in the parent, which remounts this view.
  }, [url]);

  // The shell wraps its output to the width it is told; a rotation tells it again.
  useEffect(() => {
    if (!connected) return;
    const target = socket.current;
    if (target?.readyState === WebSocket.OPEN) target.send(encodeTerminalResize(cols, 40));
  }, [cols, connected]);

  const send = (text: string) => {
    if (!text) return;
    // The capability URL is a page address; the shell listens on the socket one level down.
    const target = socket.current;
    if (target?.readyState === WebSocket.OPEN) target.send(encodeTerminalInput(text));
  };

  return (
    <View style={{ flex: 1, backgroundColor: tokens.background }}>
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        contentContainerStyle={styles.output}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
        automaticallyAdjustKeyboardInsets
      >
        <Text
          selectable
          style={[styles.text, { color: tokens.foreground }]}
          testID="computer-terminal-output"
        >
          {output}
        </Text>
      </ScrollView>
      {connected ? (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.keys}
            keyboardShouldPersistTaps="always"
          >
            {SHELL_KEYS.map((key) => (
              <Text
                key={key.label}
                accessibilityRole="button"
                accessibilityLabel={key.label}
                onPress={() => send(key.keys)}
                style={[styles.key, { borderColor: tokens.border, color: tokens.mutedForeground }]}
              >
                {key.label}
              </Text>
            ))}
          </ScrollView>
          <View style={[styles.inputRow, { borderColor: tokens.border }]}>
            <Text style={{ color: tokens.mutedForeground }}>$</Text>
            <EllaInput
              value={command}
              onChangeText={setCommand}
              onSubmitEditing={() => {
                send(`${command}\r`);
                setCommand("");
              }}
              placeholder={t`Command`}
              placeholderTextColor={tokens.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              returnKeyType="send"
              submitBehavior="submit"
              containerStyle={{ flex: 1 }}
              style={styles.input}
            />
          </View>
        </>
      ) : (
        <View style={[styles.inputRow, { borderColor: tokens.border }]}>
          {output ? (
            <Text style={{ color: tokens.mutedForeground }}>{t`Shell disconnected`}</Text>
          ) : null}
          <NativeActionButton label={t`Reconnect`} prominence="secondary" onPress={onReconnect} />
        </View>
      )}
    </View>
  );
}

/** The shell's address for one read, or the reason there is none. */
export function ComputerTerminalPanel({
  url,
  error,
  onReconnect,
}: {
  url: string | null;
  error: string | null;
  onReconnect: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  if (error)
    return (
      <View style={styles.center}>
        <Text style={{ color: tokens.destructive, textAlign: "center" }}>{error}</Text>
        <NativeActionButton label={t`Try again`} prominence="secondary" onPress={onReconnect} />
      </View>
    );
  if (!url)
    return (
      <View style={styles.center}>
        <ActivityIndicator color={tokens.mutedForeground} />
      </View>
    );
  return <ComputerTerminal key={url} url={url} onReconnect={onReconnect} />;
}

const styles = StyleSheet.create({
  output: { padding: 12 },
  text: { fontSize: 12, lineHeight: 16, fontFamily: "Menlo" },
  keys: { gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  key: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    fontSize: 12,
    fontWeight: "500",
    overflow: "hidden",
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  input: { fontSize: 14 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 16 },
});
