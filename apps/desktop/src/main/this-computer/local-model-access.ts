import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { EllaDesktopLocalModelEndpoint } from "@ella/contracts";
import { readPrivateFile, writePrivateFile } from "../setup/setup-store.js";

const MAX_SAVED_ENDPOINTS = 32;
const MAX_FILE_BYTES = 32 * 1024;

export interface LocalModelDeviceScope {
  origin: string;
  userId: string;
  deviceId: string;
}

export interface LocalModelDevice {
  scope: LocalModelDeviceScope;
  isCurrent: () => boolean;
  /** Verifies the active sign-in is the one with access to this paired device. */
  verify: () => Promise<boolean>;
}

function scopeKey(scope: LocalModelDeviceScope) {
  return createHash("sha256")
    .update(JSON.stringify([scope.origin, scope.userId, scope.deviceId]))
    .digest("hex");
}

/** Native-only permission storage. The server carries an opaque ID, never an address to dial. */
export function createLocalModelAccess(deps: {
  userDataDir: string;
  confirm: (origin: string, baseUrl: string) => Promise<boolean>;
}) {
  const directory = path.join(deps.userDataDir, "local-models");
  const fileFor = (key: string) => path.join(directory, `${key}.json`);
  let pending: {
    key: string;
    baseUrl: string;
    result: Promise<EllaDesktopLocalModelEndpoint | null>;
  } | null = null;

  async function read(key: string) {
    const raw = await readPrivateFile(fileFor(key), MAX_FILE_BYTES);
    try {
      const saved: unknown = raw === null ? null : JSON.parse(raw);
      if (!saved || typeof saved !== "object" || Array.isArray(saved))
        return new Map<string, string>();
      return new Map(
        Object.entries(saved).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } catch {
      return new Map<string, string>();
    }
  }

  return {
    async resolve(scope: LocalModelDeviceScope, endpointId: string) {
      const { normalizeLocalModelBaseUrl } = await import("@ella/adapters/local-model-endpoint");
      return normalizeLocalModelBaseUrl((await read(scopeKey(scope))).get(endpointId));
    },
    async authorize(
      device: LocalModelDevice,
      baseUrl: string,
      validCaller: () => boolean,
    ): Promise<EllaDesktopLocalModelEndpoint | null> {
      const { normalizeLocalModelBaseUrl } = await import("@ella/adapters/local-model-endpoint");
      const normalized = normalizeLocalModelBaseUrl(baseUrl);
      if (!normalized || !validCaller() || !device.isCurrent()) return null;
      const { origin, deviceId } = device.scope;
      const key = scopeKey(device.scope);
      if (pending) {
        if (pending.key !== key || pending.baseUrl !== normalized) return null;
        const result = await pending.result;
        return validCaller() && device.isCurrent() ? result : null;
      }
      const result = (async () => {
        const saved = await read(key);
        if (!validCaller() || !device.isCurrent()) return null;
        for (const [endpointId, savedUrl] of saved) {
          if (savedUrl === normalized) return { deviceId, endpointId };
        }
        if (saved.size >= MAX_SAVED_ENDPOINTS) return null;
        if (!(await deps.confirm(origin, normalized))) return null;
        if (!validCaller() || !(await device.verify()) || !validCaller()) return null;
        const endpointId = randomUUID();
        saved.set(endpointId, normalized);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (!validCaller() || !device.isCurrent()) return null;
        await writePrivateFile(fileFor(key), JSON.stringify(Object.fromEntries(saved)));
        return validCaller() && device.isCurrent() ? { deviceId, endpointId } : null;
      })().finally(() => {
        pending = null;
      });
      pending = { key, baseUrl: normalized, result };
      return result;
    },
  };
}
