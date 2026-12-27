import { installPushHandlers, type PushWorkerScope } from "./push-worker";
import type { ServiceWorkerScope } from "./service-worker";
import { installServiceWorker } from "./service-worker";

declare const self: ServiceWorkerScope & PushWorkerScope;
// Replaced with the built shell and its versioned cache name by the PWA build plugin.
declare const __SAYGORU_SW_PRECACHE__: string[];
declare const __SAYGORU_SW_CACHE__: string;

installServiceWorker(self, __SAYGORU_SW_PRECACHE__, __SAYGORU_SW_CACHE__);
installPushHandlers(self);
