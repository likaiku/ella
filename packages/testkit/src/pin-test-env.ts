import { randomUUID } from "node:crypto";
import { afterAll } from "vitest";
import { pinLocalSecretStore } from "./pin-secret-store.js";

// Metro defines this in the app bundle; modules that read it at import time (Expo's
// async-require setup) need it under Node as well.
(globalThis as typeof globalThis & { __DEV__?: boolean }).__DEV__ ??= false;

const dom = (
  globalThis as typeof globalThis & {
    jsdom?: { window: { localStorage: unknown } };
  }
).jsdom;

if (dom) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  // Vitest skips host globals even when their getters return undefined.
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: dom.window.localStorage,
  });
  afterAll(() => {
    if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
}

// jsdom has no IntersectionObserver; the shared motion surfaces watch visibility with one.
if (dom && !("IntersectionObserver" in globalThis)) {
  Object.defineProperty(globalThis, "IntersectionObserver", {
    configurable: true,
    writable: true,
    value: class {
      readonly callback: (
        entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>,
        observer: unknown,
      ) => void;
      constructor(
        callback: (
          entries: Array<{ target: Element; isIntersecting: boolean; intersectionRatio: number }>,
          observer: unknown,
        ) => void,
      ) {
        this.callback = callback;
      }
      // Without a viewport everything is in view, so lazy content still loads.
      // The entry carries its target: watchers key their state on it.
      observe(target: Element) {
        this.callback([{ target, isIntersecting: true, intersectionRatio: 1 }], this);
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  });
}

// jsdom has no ResizeObserver; the shared BEUI surfaces measure their content with one.
if (dom && !("ResizeObserver" in globalThis)) {
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
}

/**
 * `pnpm test` must stay emulator-only even when a developer .env points at
 * Pi, Docker, Graphile, or live Composio. Opt-in canaries set VERIFY_PROVIDERS.
 */
if (!process.env.VERIFY_PROVIDERS) {
  process.env.ELLA_LIVE_MODEL_CATALOG = "off";
  process.env.AGENT_RUNTIME = "scripted";
  process.env.SANDBOX_PROVIDER = "fake";
  process.env.CLOUD_AGENT_PROVIDER = "emulator";
  process.env.MEDIA_GENERATION_PROVIDER = "disabled";
  delete process.env.MEDIA_GENERATION_API_KEY;
  process.env.PAID_SERVICES_PROVIDER = "disabled";
  delete process.env.PAID_SERVICES_API_KEY;
  delete process.env.CURSOR_API_KEY;
  process.env.WAKEUP_DRIVER = "memory";
  delete process.env.COMPOSIO_API_KEY;
  delete process.env.INTEGRATIONS_CATALOG_URL;
  delete process.env.EMAIL_PROVIDER;
  delete process.env.EMAIL_API_KEY;
  delete process.env.SMTP_URL;
  delete process.env.BOT_EMAIL_SMTP_URL;
  pinLocalSecretStore();
  if (!process.env.VERIFY_DATABASE) {
    delete process.env.DATABASE_URL;
    delete process.env.REALTIME_DATABASE_URL;
  }
}
delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
delete process.env.OTEL_EXPORTER_OTLP_HEADERS;
delete process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
delete process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS;
delete process.env.OTEL_CAPTURE_CONTENT;
delete process.env.MAX_TOOL_CALLS_PER_TURN;
delete process.env.MAX_MODEL_CALLS_PER_TURN;
delete process.env.MAX_INPUT_TOKENS_PER_TURN;
delete process.env.MAX_OUTPUT_TOKENS_PER_TURN;
delete process.env.MAX_TURN_DURATION_MS;
delete process.env.MAX_SANDBOX_COMMANDS_PER_RUN;
delete process.env.MAX_SANDBOX_MS_PER_RUN;
delete process.env.MAX_HELPER_DEPTH;
delete process.env.MAX_HELPER_CHILDREN_PER_RUN;
delete process.env.MAX_HELPER_TOKENS_PER_PARENT;
delete process.env.MAX_HELPER_COST_USD_PER_PARENT;
delete process.env.MAX_HELPER_LIFETIME_MS;
delete process.env.AXIOM_TOKEN;
delete process.env.AXIOM_DATASET;
delete process.env.SENTRY_DSN;
delete process.env.SENTRY_BROWSER_DSN;
if (!process.env.VERIFY_LOGGING) {
  process.env.LOG_LEVEL = "off";
}

// Tests must never inherit a developer's proxy or Node's host proxy mode.
delete process.env.NODE_USE_ENV_PROXY;
for (const name of [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
]) {
  delete process.env[name];
}

// Tests must never export product analytics to a configured collector.
process.env.ANALYTICS_PROVIDER = "none";

// The mobile app's compiled-in default server comes from the build it was made
// for; tests run against the loopback fixtures instead.
process.env.EXPO_PUBLIC_API_URL = "http://127.0.0.1:3100";

// Postgres suites connect as the runtime login. A protected table reached
// without runAsTenant/runAsSystem returns nothing there, as in production, so
// fail the suite on it instead. Loaded only then: other tests need no database.
if (process.env.VERIFY_DATABASE) {
  const { createPool, drainUnscopedDatabaseAccess } = await import("@ella/db");
  // Each app reconciles all durable work in its database, including a fixture's unfinished
  // runs, so parallel files each get a copy of the pristine migrated database.
  if (process.env.COPY_TEST_DATABASE) {
    const owner = new URL(process.env.DATABASE_MIGRATION_URL!);
    const template = owner.pathname.slice(1);
    const copy = `${template}_${randomUUID().replaceAll("-", "")}`;
    owner.pathname = "/postgres";
    const admin = createPool(owner.href);
    try {
      await admin.query(`CREATE DATABASE "${copy}" TEMPLATE "${template}"`);
      // Timestamp columns hold UTC and SQL compares them with CURRENT_TIMESTAMP, as on the
      // UTC servers we deploy to; a developer's Postgres otherwise takes the machine's zone.
      await admin.query(`ALTER DATABASE "${copy}" SET timezone TO 'UTC'`);
    } finally {
      await admin.end();
    }
    for (const name of ["DATABASE_URL", "DATABASE_MIGRATION_URL", "REALTIME_DATABASE_URL"]) {
      const url = new URL(process.env[name]!);
      url.pathname = `/${copy}`;
      process.env[name] = url.href;
    }
  }
  afterAll(() => {
    const sites = drainUnscopedDatabaseAccess();
    if (sites.length) {
      throw new Error(
        `Database access without a tenant or system context:\n\n${sites.join("\n\n")}`,
      );
    }
  });
}
