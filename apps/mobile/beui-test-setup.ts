import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, expect } from "vitest";

// RNTL installs its matchers and lifecycle hooks on the test runner's globals.
Object.assign(globalThis, { afterAll, afterEach, beforeAll, expect });

// RNTL 14 ships CommonJS. Vitest externalizes it, so its internal
// require("react-native") bypasses Vite aliases and vi.mock. Route that require
// to the same deterministic host used by ESM imports; never load native Flow.
const require = createRequire(import.meta.url);
const Module = require("node:module") as typeof import("node:module") & {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const load = Module._load;
Module._load = function loadNativeTestHost(request, parent, isMain) {
  if (request === "react-native") {
    return require("./components/ui/beui/native-test-host.cjs");
  }
  return load.call(this, request, parent, isMain);
};

// Load the externalized CommonJS package after the hook and globals are in place
// so test files share its registered cleanup and act environment.
require("@testing-library/react-native");
