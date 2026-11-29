import { readFileSync } from "node:fs";
import { build } from "esbuild";

/**
 * The server a fresh install opens, baked into this build. `ELLA_DEFAULT_SERVER_URL`
 * names it for a release build without writing an address into this repository;
 * otherwise `default-server.json` is read, and an empty `url` ships no default. A
 * saved setup and `ELLA_WEB_URL` still win over it.
 */
function defaultServerUrl() {
  const fromEnv = process.env.ELLA_DEFAULT_SERVER_URL?.trim() ?? "";
  if (fromEnv !== "") return serverOrigin(fromEnv, "ELLA_DEFAULT_SERVER_URL");

  let config;
  try {
    config = JSON.parse(readFileSync(new URL("../default-server.json", import.meta.url), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
  const raw = typeof config.url === "string" ? config.url.trim() : "";
  if (raw === "") return "";
  return serverOrigin(raw, "default-server.json url");
}

function serverOrigin(raw, name) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute http(s) URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must be an absolute http(s) URL: ${raw}`);
  }
  return url.origin;
}

await build({
  entryPoints: ["src/main/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  sourcemap: true,
  // Trim generated formatting from startup code while preserving names and source maps.
  minifyWhitespace: true,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
  },
  external: ["electron", "electron-updater", "koffi", "@sentry/electron", "ssh2"],
  // Only the release workflow's builds report errors; local and agent builds never do.
  define: {
    "process.env.ELLA_DESKTOP_RELEASE": JSON.stringify(process.env.ELLA_DESKTOP_RELEASE ?? ""),
    // Self-hosted builds associated with their own passkey domain (see src/main/auth/passkeys.ts).
    "process.env.ELLA_PASSKEY_RP_ID": JSON.stringify(process.env.ELLA_PASSKEY_RP_ID ?? ""),
    "process.env.ELLA_DEFAULT_SERVER_URL": JSON.stringify(defaultServerUrl()),
  },
});
