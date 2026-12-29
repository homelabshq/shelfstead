import { db, settings } from "../db/index.js";

export interface AppSettings {
  downloadFolder: string;
  kiwixServeUrl: string; // Empty: same host as this app, see kiwix-url.ts
  catalogSyncInterval: string; // cron expression
  maxConcurrentDownloads: string;
}

// Used until a value is saved from the settings page
const DEFAULT_SETTINGS: AppSettings = {
  downloadFolder: process.env.DOWNLOAD_FOLDER || "/app/zim-files",
  kiwixServeUrl: process.env.KIWIX_SERVE_URL || "",
  catalogSyncInterval: "0 0 * * *", // Daily at midnight
  maxConcurrentDownloads: "2",
};

// Older versions stored this default on first start, so it isn't a user's choice
const OLD_DEFAULT_KIWIX_URL = "http://localhost:8080";

export function getAllSettings(): AppSettings {
  const result = { ...DEFAULT_SETTINGS };
  for (const { key, value } of db.select().from(settings).all()) {
    if (key === "kiwixServeUrl" && value === OLD_DEFAULT_KIWIX_URL) continue;
    if (value && key in result) {
      result[key as keyof AppSettings] = value;
    }
  }
  return result;
}

export function getSetting(key: keyof AppSettings): string {
  return getAllSettings()[key];
}

export function saveSettings(values: AppSettings): void {
  db.transaction((tx) => {
    for (const [key, value] of Object.entries(values)) {
      tx.insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    }
  });
}
