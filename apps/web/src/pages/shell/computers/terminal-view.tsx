import "@xterm/xterm/css/xterm.css";
import { encodeTerminalInput, encodeTerminalResize } from "@ella/contracts";
import { Button } from "@ella/ui-web";
import { useLingui } from "@lingui/react/macro";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { terminalSocketUrl } from "../../../lib/computers/terminal-socket";
import { useEventListener } from "../../../lib/use-event-listener";

/**
 * One shell, drawn by a terminal emulator and wired to the computer's PTY server through the
 * sealed capability the parent read. Input goes back as framed keystrokes and size changes.
 */
export function TerminalView({ url, onReconnect }: { url: string; onReconnect: () => void }) {
  const { t } = useLingui();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const terminal = useRef<Terminal | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  // The emulator draws its own caret, so a tap anywhere in the surface has to hand it focus.
  useEventListener(host, "pointerdown", () => terminal.current?.focus());

  useEffect(() => {
    if (!host) return;
    const target = terminalSocketUrl(url, window.location.href);
    if (!target) {
      setDisconnected(true);
      return;
    }
    const emulator = new Terminal({
      convertEol: false,
      cursorBlink: true,
      fontFamily: '"SFMono-Regular", Menlo, Consolas, monospace',
      fontSize: 12,
      scrollback: 5_000,
    });
    const fit = new FitAddon();
    emulator.loadAddon(fit);
    emulator.open(host);
    fit.fit();
    terminal.current = emulator;
    const socket = new WebSocket(target, ["binary"]);
    socket.binaryType = "arraybuffer";
    const send = (frame: Uint8Array<ArrayBuffer>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(frame);
    };
    socket.onopen = () => {
      setDisconnected(false);
      send(encodeTerminalResize(emulator.cols, emulator.rows));
      emulator.focus();
    };
    socket.onmessage = (event) => emulator.write(new Uint8Array(event.data as ArrayBuffer));
    // What the shell printed stays: opening another one needs a fresh capability from the parent.
    socket.onclose = () => setDisconnected(true);
    socket.onerror = () => setDisconnected(true);
    const keystrokes = emulator.onData((text) => send(encodeTerminalInput(text)));
    const resized = emulator.onResize(({ cols, rows }) => send(encodeTerminalResize(cols, rows)));
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(host);
    return () => {
      terminal.current = null;
      observer.disconnect();
      keystrokes.dispose();
      resized.dispose();
      socket.close();
      emulator.dispose();
    };
  }, [url, host]);

  return (
    <div className="relative h-full w-full bg-background" data-testid="computer-terminal">
      <div ref={setHost} className="h-full w-full px-2 pt-2" />
      {disconnected ? (
        <div
          role="status"
          className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-2 text-body-sm text-muted-foreground"
        >
          <span>{t`Shell disconnected`}</span>
          <Button variant="outline" size="sm" onClick={onReconnect}>
            {t`Reconnect`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
