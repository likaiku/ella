import { chmod, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SERVICE_NAMES } from "@ella/logging";
import { createRootLogger } from "@ella/logging/axiom";
import { serve } from "@hono/node-server";
import { computerResourceLimits } from "./computer-spec.js";
import {
  computerEgressSetting,
  dataDir,
  screenNetworkMode,
  secretBrokerSocket,
} from "./context.js";
import { ensureComputerEgress } from "./egress.js";
import { reclaimIdleComputerNetworks } from "./networks.js";
import { supervisorApp } from "./routes.js";
import { createSecretBrokerServer } from "./secret-broker.js";

export { supervisorApp };

async function startSupervisor() {
  const logger = await createRootLogger(SERVICE_NAMES.supervisor);
  // Resolve the ceilings before binding the port. They are otherwise parsed inside
  // containerCreateOptions, so a malformed ELLA_COMPUTER_* value would let the supervisor start
  // and pass its healthcheck, then fail the first POST /computers with a 500 that reads like a
  // Docker problem. Failing here names the variable while the deployment is still coming up.
  computerResourceLimits();
  if (computerEgressSetting !== "open" && screenNetworkMode !== "internal") {
    void ensureComputerEgress().catch((error) =>
      logger.error("computer egress probe failed", error),
    );
  }
  void reclaimIdleComputerNetworks().catch((error) => {
    logger.error("computer network reclaim failed", error);
  });
  const port = Number(process.env.SUPERVISOR_PORT ?? 7091);
  const hostname = process.env.SUPERVISOR_HOST ?? "127.0.0.1";
  await mkdir(dataDir, { recursive: true });
  await rm(secretBrokerSocket, { force: true });
  const brokerServer = createSecretBrokerServer(supervisorApp);
  await new Promise<void>((resolve, reject) => {
    brokerServer.once("error", reject);
    brokerServer.listen(secretBrokerSocket, () => {
      brokerServer.off("error", reject);
      resolve();
    });
  });
  await chmod(secretBrokerSocket, 0o666);
  const server = serve({ fetch: supervisorApp.fetch, hostname, port }, () => {
    logger.info("supervisor listening", { "http.host": hostname, "http.port": port });
  });
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    await closeListeningServer(server);
    await closeListeningServer(brokerServer);
    await rm(secretBrokerSocket, { force: true });
    await logger.flush({ timeoutMs: 2_000 });
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
  return server;
}

function closeListeningServer(server: {
  close(callback?: (err?: Error) => void): void;
  closeIdleConnections?: () => void;
}): Promise<void> {
  server.closeIdleConnections?.();
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // A rejected startup keeps Node's default: the error is printed and the process exits.
  void startSupervisor();
}
