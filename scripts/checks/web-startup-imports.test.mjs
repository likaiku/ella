import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const entry = "apps/web/src/main.tsx";
const app = "apps/web/src/App.tsx";
const rareRoutes = [
  "./pages/SharedPage",
  "./pages/integrations/IntegrationSetup",
  "./pages/integrations/McpOAuthCallback",
  "./pages/integrations/SlackInstallCallback",
];

function text(file) {
  return readFileSync(path.join(root, file), "utf8");
}

function resolveImport(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`];
  return (
    candidates.find(
      (candidate) =>
        existsSync(path.join(root, candidate)) && statSync(path.join(root, candidate)).isFile(),
    ) ?? null
  );
}

function staticImports(file) {
  return [
    ...text(file).matchAll(
      /^\s*(?:import|export)\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm,
    ),
  ].map((match) => match[1]);
}

function lazyImports(file) {
  return [...text(file).matchAll(/lazyComponent\(\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']/g)].map(
    (match) => match[1],
  );
}

test("rare web routes stay out of the startup static import graph", () => {
  const startupImports = new Set(
    staticImports(entry).map((specifier) => resolveImport(entry, specifier)),
  );
  assert.equal(startupImports.has(app), true, "The startup entry must still load the app shell");
  const eagerlyReachable = staticImports(app).filter((specifier) => rareRoutes.includes(specifier));
  assert.deepEqual(
    eagerlyReachable,
    [],
    "Load rarely visited routes with lazyComponent so their implementations do not ship in web-startup",
  );
});

test("rare web routes have explicit lazy boundaries in the app shell", () => {
  const loaded = new Set(lazyImports(app));
  assert.deepEqual(
    rareRoutes.filter((specifier) => !loaded.has(specifier)),
    [],
    "Each rare route must use the app's preload-recovery-aware lazyComponent boundary",
  );
});
