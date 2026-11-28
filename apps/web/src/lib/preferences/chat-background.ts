import { createChatBackgroundStore } from "@ella/chat-ui/chat-background";
import { bestEffort } from "@ella/logging/best-effort";

const storeName = "backgrounds";

async function withBackgroundStorage<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("ella-chat-background", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const request = work(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(request.error ?? transaction.error);
    });
  } finally {
    db.close();
  }
}

export const chatBackground = createChatBackgroundStore({
  async read(scope) {
    if (typeof indexedDB === "undefined") return null;
    const stored = await bestEffort(
      "read chat background",
      withBackgroundStorage("readonly", (store) => store.get(scope)),
    );
    return stored instanceof Blob ? stored : null;
  },
  async write(scope, input: Blob | null) {
    if (input === null) {
      await withBackgroundStorage("readwrite", (store) => store.delete(scope));
    } else {
      await withBackgroundStorage("readwrite", (store) => store.put(input, scope));
    }
    return input;
  },
});
