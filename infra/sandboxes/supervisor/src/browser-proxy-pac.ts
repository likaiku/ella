/** The computer environment variable ella-browser reads for --proxy-pac-url. */
export const BROWSER_PROXY_PAC_ENV = "ELLA_BROWSER_PROXY_PAC_URL";
// Chromium takes the PAC script as one argument; a data: URL holds the whole script.
const MAX_BROWSER_PROXY_PAC_URL_LENGTH = 64 * 1024;
const BROWSER_PROXY_PAC_PROTOCOLS: Record<string, true> = {
  "http:": true,
  "https:": true,
  "data:": true,
};

/**
 * Proxy auto-config (PAC) script for the bot browser, from SANDBOX_COMPUTER_BROWSER_PROXY_PAC_URL:
 * an absolute http://, https:// or data: URL. The script decides per request which sites go
 * through a proxy and which connect directly. Unset leaves the browser's connections as they are.
 */
export function resolveComputerBrowserProxyPacUrl(
  value = process.env.SANDBOX_COMPUTER_BROWSER_PROXY_PAC_URL,
): string | undefined {
  const raw = (value ?? "").trim();
  if (!raw) return undefined;
  const fail = (reason: string) =>
    new Error(`Unsupported SANDBOX_COMPUTER_BROWSER_PROXY_PAC_URL: ${reason}`);
  if (raw.length > MAX_BROWSER_PROXY_PAC_URL_LENGTH) throw fail("longer than 64 KiB");
  // The browser launcher passes it as a single flag, so it cannot hold spaces.
  if (/\s/.test(raw) || [...raw].some((char) => char <= " " || char === "\u007f"))
    throw fail("contains whitespace or control characters (base64-encode a data: URL)");
  let protocol: string;
  try {
    protocol = new URL(raw).protocol;
  } catch {
    throw fail("expected an absolute http://, https:// or data: URL");
  }
  if (!BROWSER_PROXY_PAC_PROTOCOLS[protocol])
    throw fail(`expected an http://, https:// or data: URL, received ${protocol}`);
  return raw;
}

/** Whether a computer's environment carries the configured PAC URL (none configured: none set). */
export function computerBrowserProxyPacMatches(
  env: string[] | null | undefined,
  desired?: string,
): boolean {
  const prefix = `${BROWSER_PROXY_PAC_ENV}=`;
  const have = (env ?? []).filter((entry) => entry.startsWith(prefix));
  if (desired === undefined) return have.length === 0;
  return have.length === 1 && have[0] === `${prefix}${desired}`;
}
