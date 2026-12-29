import { createHash } from "crypto";
import { existsSync } from "fs";
import { basename, join } from "path";
import { catalogBooks, db } from "../db/index.js";
import { getCurrentBooks, LINK_PREFIX } from "./catalog.js";
import { getDownloadInfo, startDownload } from "./downloader.js";
import { getSetting } from "./settings.js";
import { parseZimName } from "./zim-name.js";

/** Check what the user entered and find the best address for it */
export function parseLink(text: string): URL {
  if (!URL.canParse(text) || !/^https?:$/.test(new URL(text).protocol)) {
    throw new Error("Enter a link that starts with http:// or https://");
  }
  const url = new URL(text);
  url.hash = "";
  // Kiwix describes its files, with checksums and mirrors, in one next to them
  const file = /\.zim(\.(meta4|torrent|magnet|sha256))?$/i;
  if (
    /^((mirror|lb)\.)?download\.kiwix\.org$/.test(url.hostname) &&
    file.test(url.pathname)
  ) {
    url.hostname = "download.kiwix.org"; // Not all the others have that file
    url.pathname = url.pathname.replace(file, ".zim.meta4");
  }
  return url;
}

/**
 * Download a ZIM file that isn't in the catalog. It gets an entry of its own
 * that searches don't show, so everything else treats it like any other book.
 */
export async function addLink(
  text: string,
  { title, publisher }: { title?: string; publisher?: string } = {}
): Promise<void> {
  const url = parseLink(text);
  const { fileName, size } = await getDownloadInfo(url.href);

  if (existsSync(join(getSetting("downloadFolder"), fileName))) {
    throw new Error(`There is already a file named ${fileName} in your library`);
  }

  const known = getCurrentBooks().find(
    (book) => book.url && basename(book.url, ".meta4") === fileName
  );
  if (known && url.pathname.endsWith(".meta4")) return startDownload(known.id);

  const id =
    LINK_PREFIX + createHash("sha256").update(url.href).digest("hex").slice(0, 24);
  const { series, release } = parseZimName(fileName);
  const values = {
    name: series,
    title: title?.trim() || series.replace(/_/g, " "),
    publisher: publisher ?? url.hostname.replace(/^www\./, ""),
    date: release,
    size: Math.ceil((size ?? 0) / 1024),
    url: url.href,
    syncedAt: null,
  };
  db.insert(catalogBooks)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: catalogBooks.id, set: values })
    .run();
  await startDownload(id);
}

