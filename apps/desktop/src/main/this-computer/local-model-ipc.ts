import { dialog } from "electron";
import type { UserDeviceAccess } from "../auth/user-device.js";
import { desktop } from "../desktop-state.js";
import { t } from "../i18n.js";
import type { IpcCaller } from "../ipc/ipc.js";
import { handleIpc, sentFrom } from "../ipc/ipc.js";
import { remoteServerOrigin } from "../windows/app-window.js";
import { createLocalModelAccess } from "./local-model-access.js";

export function registerLocalModelIpc(
  userDataDir: string,
  devices: () => UserDeviceAccess | undefined,
) {
  const access = createLocalModelAccess({
    userDataDir,
    async confirm(origin, baseUrl) {
      const window = desktop.mainWindow;
      if (!window || window.isDestroyed()) return false;
      const answer = await dialog.showMessageBox(window, {
        type: "question",
        message: t("Allow local model access?"),
        detail: t(
          "{host} can send conversations from your Ella account to the model server at {address}.",
          {
            host: new URL(origin).host,
            address: baseUrl,
          },
        ),
        buttons: [t("Cancel"), t("Allow")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return answer.response === 1;
    },
  });

  async function callerDevice(event: IpcCaller) {
    const origin = remoteServerOrigin();
    if (origin === null) return null;
    const valid = () => sentFrom("app", event) && remoteServerOrigin() === origin;
    const device = await devices()?.localModelDevice(origin);
    return device && valid() ? { device, valid } : null;
  }

  handleIpc("desktop.localModels.authorize", async (event, baseUrl) => {
    const { normalizeLocalModelBaseUrl } = await import("@ella/adapters/local-model-endpoint");
    const normalized = normalizeLocalModelBaseUrl(baseUrl);
    if (!normalized) return null;
    const caller = await callerDevice(event);
    return caller ? access.authorize(caller.device, normalized, caller.valid) : null;
  });

  handleIpc("desktop.localModels.discover", async (event, baseUrl) => {
    const { discoverLocalModels, normalizeLocalModelBaseUrl } = await import(
      "@ella/adapters/local-model-endpoint"
    );
    const manual = baseUrl === undefined ? undefined : normalizeLocalModelBaseUrl(baseUrl);
    if (manual === null) return [];
    const caller = await callerDevice(event);
    if (!caller) return [];
    if (manual && !(await access.authorize(caller.device, manual, caller.valid))) return [];
    const found = await discoverLocalModels(manual);
    return caller.valid() && caller.device.isCurrent() ? found : [];
  });

  return access.resolve;
}
