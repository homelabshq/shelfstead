import {
  db,
  localZims,
  catalogBooks,
  downloads,
  type LocalZim,
} from "../db/index.js";
import { eq, inArray } from "drizzle-orm";
import { getSetting } from "./settings.js";
import {
  bookColumns,
  getCurrentBooks,
  LINK_PREFIX,
  type Book,
} from "./catalog.js";
import { parseZimName } from "./zim-name.js";
import { writeKiwixLibrary } from "./kiwix-library.js";
import { join } from "path";
import { mkdir, readdir, stat, unlink } from "fs/promises";

/**
 * Bring the local_zims table in line with the download folder and link every
 * file to the current catalog release of the same book.
 */
export async function scanLibrary(): Promise<number> {
  const folder = getSetting("downloadFolder");
  await mkdir(folder, { recursive: true });

  const names = (await readdir(folder)).filter((name) =>
    name.toLowerCase().endsWith(".zim")
  );
  const found = await Promise.all(
    names.map(async (fileName) => {
      const filePath = join(folder, fileName);
      const stats = await stat(filePath).catch(() => null);
      return stats?.isFile() ? [{ fileName, filePath, size: stats.size }] : [];
    })
  );
  const files = found.flat();

  const catalog = new Map<string, Book>();
  for (const book of getCurrentBooks()) {
    if (book.url) catalog.set(parseZimName(book.url).series, book);
  }

  const known = new Map(
    db.select().from(localZims).all().map((zim) => [zim.filePath, zim])
  );

  // Files from a link are only known by where they were downloaded to. If a
  // path was used several times, the last download is what is there now.
  const downloaded = new Map(
    db
      .select({ path: downloads.filePath, bookId: downloads.bookId })
      .from(downloads)
      .where(eq(downloads.status, "completed"))
      .orderBy(downloads.completedAt)
      .all()
      .map(({ path, bookId }) => [path, bookId])
  );

  // An update is only useful if we don't already have a newer file next to it
  const newestLocal = new Map<string, string>();
  for (const { fileName } of files) {
    const { series, release } = parseZimName(fileName);
    if (release && release > (newestLocal.get(series) ?? "")) {
      newestLocal.set(series, release);
    }
  }

  db.transaction((tx) => {
    const now = new Date();
    for (const { fileName, filePath, size } of files) {
      const { series, release } = parseZimName(fileName);
      const existing = known.get(filePath);
      known.delete(filePath);

      const book = catalog.get(series);
      const latest = book?.url ? parseZimName(book.url).release : null;
      const newest = newestLocal.get(series);

      // Someone chose exactly this file, so it isn't replaced by a newer one
      const source = downloaded.get(filePath) ?? existing?.bookId;
      const linkedId = source?.startsWith(LINK_PREFIX) ? source : null;

      const values = {
        fileSize: size,
        bookId: linkedId ?? book?.id ?? existing?.bookId ?? null,
        hasUpdate: Boolean(!linkedId && latest && newest && latest > newest),
        lastChecked: now,
      };

      if (existing) {
        tx.update(localZims)
          .set(values)
          .where(eq(localZims.id, existing.id))
          .run();
      } else {
        tx.insert(localZims)
          .values({
            ...values,
            filePath,
            fileName,
            catalogDate: release,
            discoveredAt: now,
          })
          .run();
      }
    }

    // Whatever is left no longer exists on disk
    const removed = [...known.values()].map((zim) => zim.id);
    if (removed.length > 0) {
      tx.delete(localZims).where(inArray(localZims.id, removed)).run();
    }
  });

  console.log(`Found ${files.length} ZIM files in ${folder}`);
  await writeKiwixLibrary(folder, getLocalLibrary());
  return files.length;
}

export interface LocalZimWithCatalog extends LocalZim {
  catalogInfo: Book | null;
  /** A newer release of the same book is also in the library */
  isOldRelease: boolean;
}

export function getLocalLibrary(): LocalZimWithCatalog[] {
  const rows = db
    .select({ local: localZims, catalog: bookColumns })
    .from(localZims)
    .leftJoin(catalogBooks, eq(localZims.bookId, catalogBooks.id))
    .orderBy(localZims.fileName)
    .all();

  const newest = new Map<string, string>();
  for (const { local } of rows) {
    const { series, release } = parseZimName(local.fileName);
    if (release && release > (newest.get(series) ?? "")) {
      newest.set(series, release);
    }
  }

  return rows.map(({ local, catalog }) => {
    const { series, release } = parseZimName(local.fileName);
    return {
      ...local,
      // The join yields a computed hasIcon even when no catalog entry matched
      catalogInfo: catalog?.id ? (catalog as Book) : null,
      isOldRelease: release !== null && release < (newest.get(series) ?? ""),
    };
  });
}

export function getLocalZim(id: number): LocalZim | undefined {
  return db.select().from(localZims).where(eq(localZims.id, id)).get();
}

/** Delete a ZIM file from disk and from the library */
export async function deleteLocalZim(zim: LocalZim): Promise<void> {
  try {
    await unlink(zim.filePath);
  } catch (err) {
    // Already gone is fine; anything else means the file is still there
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  await scanLibrary();
}

/** Delete older releases of the book in the given, newly downloaded file */
export async function removeOldReleases(fileName: string): Promise<void> {
  const { series, release } = parseZimName(fileName);
  const zims = getLocalLibrary();
  // Only ever delete something if the new file really made it into the library
  if (!release || !zims.some((zim) => zim.fileName === fileName)) return;

  for (const zim of zims) {
    if (zim.bookId?.startsWith(LINK_PREFIX)) continue;
    const other = parseZimName(zim.fileName);
    if (other.series === series && other.release && other.release < release) {
      console.log(`Deleting ${zim.fileName}, replaced by ${fileName}`);
      await deleteLocalZim(zim);
    }
  }
}

export interface LibraryStatus {
  hasUpdate: boolean;
  localZimId: number;
}

/** Library status by catalog book id, for books that are in the library */
export function getLibraryStatusMap(): Map<string, LibraryStatus> {
  const rows = db
    .select({
      id: localZims.id,
      bookId: localZims.bookId,
      hasUpdate: localZims.hasUpdate,
    })
    .from(localZims)
    .orderBy(localZims.fileName) // Newest release last, so it wins
    .all();

  const statusMap = new Map<string, LibraryStatus>();
  for (const { id, bookId, hasUpdate } of rows) {
    if (bookId) {
      statusMap.set(bookId, { hasUpdate: hasUpdate ?? false, localZimId: id });
    }
  }
  return statusMap;
}
