import type { RealtimeFanout, SecretStore } from "@ella/adapter-kit";
import { createSecretStore } from "@ella/adapters";
import { resolveEncryptionKey } from "@ella/core/node/secrets-guard";

/** Worker composition without starting job hosts or database connections. */
export async function createWorkerSecretStore(
  source: NodeJS.ProcessEnv,
  realtime?: RealtimeFanout,
): Promise<SecretStore> {
  const store = createSecretStore(resolveEncryptionKey(source), source, realtime);
  await store.start();
  return store;
}
