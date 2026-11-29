/**
 * The websocket a terminal capability connects through: the sealed URL itself, one path level
 * down, which the web server proxies to the computer's PTY server.
 */
export function terminalSocketUrl(capabilityUrl: string, base: string): string | null {
  try {
    const url = new URL("websockify", new URL(capabilityUrl, base));
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.search = "";
    return url.toString();
  } catch {
    return null;
  }
}
