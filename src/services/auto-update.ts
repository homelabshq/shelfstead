import { eq } from "drizzle-orm";
import { autoUpdates, db } from "../db/index.js";
import { getLocalLibrary, removeOldReleases } from "./library.js";
import {
  CANCELLED,
  getDownloadByBookId,
  onDownloadCompleted,
  startDownload,
} from "./downloader.js";
import { notify } from "./notify.js";
import { parseZimName } from "./zim-name.js";

export const AUTO_UPDATE_MODES = ["off", "keep", "replace"] as const;
export type AutoUpdateMode = (typeof AUTO_UPDATE_MODES)[number];

/** Modes by book series; books that aren't listed are off */
export function getAutoUpdateModes(): Map<string, AutoUpdateMode> {
  const rows = db.select().from(autoUpdates).all();
  return new Map(
    rows.map((row) => [row.series, row.deleteOld ? "replace" : "keep"])
  );
}

export function setAutoUpdateMode(series: string, mode: AutoUpdateMode): void {
  if (mode === "off") {
    db.delete(autoUpdates).where(eq(autoUpdates.series, series)).run();
    return;
  }
  const deleteOld = mode === "replace";
  db.insert(autoUpdates)
    .values({ series, deleteOld })
    .onConflictDoUpdate({ target: autoUpdates.series, set: { deleteOld } })
    .run();
}

/** Queue new releases of all books with automatic updates */
export async function startAutoUpdates(): Promise<void> {
  const modes = getAutoUpdateModes();

  for (const zim of getLocalLibrary()) {
    if (!zim.hasUpdate || zim.isOldRelease || !zim.bookId) continue;
    if (!modes.has(parseZimName(zim.fileName).series)) continue;

    // Leave downloads alone that the user has paused or cancelled
    const download = getDownloadByBookId(zim.bookId);
    if (download?.status === "paused" || download?.error === CANCELLED) continue;

    try {
      await startDownload(zim.bookId);
    } catch (err) {
      const title = zim.catalogInfo?.title ?? zim.fileName;
      const message = `${title}: ${(err as Error).message}`;
      console.error("Automatic update failed:", message);
      notify("Automatic update failed", message);
    }
  }
}

/** Delete the previous releases of a book once its update is complete */
onDownloadCompleted(async (fileName) => {
  const { series } = parseZimName(fileName);
  if (getAutoUpdateModes().get(series) === "replace") {
    await removeOldReleases(fileName);
  }
});
