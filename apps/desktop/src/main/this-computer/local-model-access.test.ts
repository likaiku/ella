import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deferred } from "@ella/core/test-async";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalModelDevice } from "./local-model-access.js";
import { createLocalModelAccess } from "./local-model-access.js";

const scope = { origin: "https://ella.example", userId: "account-1", deviceId: "device-1" };
const device: LocalModelDevice = {
  scope,
  isCurrent: () => true,
  verify: async () => true,
};
const caller = () => true;
let userDataDir: string;

beforeEach(async () => {
  userDataDir = await mkdtemp(path.join(tmpdir(), "ella-local-model-"));
});
afterEach(async () => {
  await rm(userDataDir, { recursive: true, force: true });
});

it("saves one approval for the exact origin, device and account", async () => {
  const confirm = vi.fn(async () => true);
  const access = createLocalModelAccess({ userDataDir, confirm });
  const endpoint = await access.authorize(device, "localhost:11434/", caller);
  expect(endpoint).toMatchObject({ deviceId: scope.deviceId, endpointId: expect.any(String) });
  expect(confirm).toHaveBeenCalledWith(scope.origin, "http://127.0.0.1:11434/v1");

  const reloaded = createLocalModelAccess({ userDataDir, confirm });
  const endpointId = endpoint?.endpointId ?? "";
  await expect(reloaded.resolve(scope, endpointId)).resolves.toBe("http://127.0.0.1:11434/v1");
  await expect(reloaded.authorize(device, "http://127.0.0.1:11434/v1", caller)).resolves.toEqual(
    endpoint,
  );
  await expect(reloaded.resolve({ ...scope, userId: "account-2" }, endpointId)).resolves.toBeNull();
  await expect(
    reloaded.resolve({ ...scope, origin: "https://other.example" }, endpointId),
  ).resolves.toBeNull();
  await expect(
    reloaded.resolve({ ...scope, deviceId: "device-2" }, endpointId),
  ).resolves.toBeNull();
  await expect(reloaded.resolve(scope, "unapproved")).resolves.toBeNull();
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("discards a confirmation when the app window or session changes while the prompt is open", async () => {
  const answer = deferred<boolean>();
  const confirm = vi.fn(() => answer.promise);
  let current = true;
  const access = createLocalModelAccess({ userDataDir, confirm });
  const first = access.authorize(device, "localhost:11434", () => current);
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  current = false;
  answer.resolve(true);
  await expect(first).resolves.toBeNull();

  const next = createLocalModelAccess({ userDataDir, confirm: async () => false });
  await expect(next.authorize(device, "localhost:11434", caller)).resolves.toBeNull();
});

it("rejects non-loopback addresses before requesting any permission", async () => {
  const confirm = vi.fn(async () => true);
  const access = createLocalModelAccess({ userDataDir, confirm });
  await expect(access.authorize(device, "http://192.168.1.8:11434/v1", caller)).resolves.toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});
