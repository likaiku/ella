import { expect, it, vi } from "vitest";
import { openServerOnFirstLaunch } from "./cloud-startup.js";

it("retries the first-launch server and finishes when it opens", async () => {
  const open = vi
    .fn<() => Promise<{ ok: boolean; error?: string }>>()
    .mockResolvedValueOnce({ ok: false, error: "Could not reach that address." })
    .mockResolvedValueOnce({ ok: true });
  const recover = vi.fn(async () => "retry" as const);

  await expect(openServerOnFirstLaunch(open, recover, () => false)).resolves.toBeUndefined();
  expect(open).toHaveBeenCalledTimes(2);
  expect(recover).toHaveBeenCalledExactlyOnceWith("Could not reach that address.");
});

it("offers the server chooser only when the user selects it", async () => {
  const open = vi.fn(async () => ({ ok: false, error: "Could not reach that address." }));
  const recover = vi.fn(async () => "change-server" as const);

  await expect(openServerOnFirstLaunch(open, recover, () => false)).resolves.toBe("change-server");
  expect(open).toHaveBeenCalledOnce();
});

it("leaves a closed launch alone", async () => {
  const open = vi.fn(async () => ({ ok: false }));
  const recover = vi.fn(async () => "retry" as const);

  await expect(openServerOnFirstLaunch(open, recover, () => false)).resolves.toBeUndefined();
  expect(recover).not.toHaveBeenCalled();
});
