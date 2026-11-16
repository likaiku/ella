import type { ServiceWorkerScope } from "./service-worker";
import { installServiceWorker } from "./service-worker";

declare const self: ServiceWorkerScope;
// Replaced with the built shell and its versioned cache name by the PWA build plugin.
declare const __ELLA_SW_PRECACHE__: string[];
declare const __ELLA_SW_CACHE__: string;

installServiceWorker(self, __ELLA_SW_PRECACHE__, __ELLA_SW_CACHE__);
