import defaultServer from "../../../default-server.json";

/**
 * The server a fresh install opens, baked into this build from `default-server.json`.
 * Empty when that file has no `url`; an invalid one fails the build rather than
 * silently pointing the app at loopback. `EXPO_PUBLIC_API_URL` still wins over it.
 */
export function defaultServerUrl(): string {
  const raw = typeof defaultServer.url === "string" ? defaultServer.url.trim() : "";
  if (raw === "") return "";

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`default-server.json url must be an absolute http(s) URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`default-server.json url must be an absolute http(s) URL: ${raw}`);
  }
  return url.origin;
}
