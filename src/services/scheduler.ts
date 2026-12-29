import cron, { type ScheduledTask } from "node-cron";
import { getCatalogStats, syncCatalog } from "./catalog.js";
import { checkWebsites } from "./zimit.js";
import { startAutoUpdates } from "./auto-update.js";
import { processQueue } from "./downloader.js";
import { scanLibrary } from "./library.js";
import { getSetting } from "./settings.js";

let running: Promise<number> | null = null;
let task: ScheduledTask | null = null;

/**
 * Fetch the catalog, rescan so update badges reflect the new releases, and
 * start automatic updates.
 * Calls made while a sync is running share its result.
 */
export function refreshCatalog(): Promise<number> {
  running ??= (async () => {
    const count = await syncCatalog();
    try {
      await scanLibrary();
      await startAutoUpdates();
    } catch (err) {
      console.error("Could not update the library:", err);
    }
    return count;
  })().finally(() => {
    running = null;
  });
  return running;
}

function refreshInBackground(): void {
  refreshCatalog().catch((err) => console.error("Catalog sync failed:", err));
}

/** (Re)start the sync schedule from the settings */
export function scheduleCatalogSync(): void {
  void task?.stop();
  task = null;

  const expression = getSetting("catalogSyncInterval");
  if (cron.validate(expression)) {
    task = cron.schedule(expression, refreshInBackground);
  } else {
    console.error(`Ignoring invalid catalog sync schedule: ${expression}`);
  }
}

export function syncIfEmpty(): void {
  if (getCatalogStats().totalBooks === 0) refreshInBackground();
}

/**
 * Every minute, start or stop downloads if the download hours begin or end, and
 * ask Zimit about websites it is working on
 */
export function startMinuteTasks(): void {
  cron.schedule("* * * * *", () => {
    processQueue();
    void checkWebsites();
  });
}
