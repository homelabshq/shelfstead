import {
  db,
  catalogBooks,
  downloads,
  type Download,
  type NewDownload,
} from "../db/index.js";
import { and, asc, count, desc, eq, inArray, ne } from "drizzle-orm";
import { existsSync, renameSync, statSync } from "fs";
import { mkdir, rename, rm, stat } from "fs/promises";
import { basename, dirname, join } from "path";
import { setTimeout as sleep } from "timers/promises";
import { XMLParser } from "fast-xml-parser";
import { escapeXml } from "./xml.js";
import { getSetting } from "./settings.js";
import { formatBytes, getDiskSpace, hasEnoughSpace } from "./disk.js";
import { getBookById } from "./catalog.js";
import { scanLibrary } from "./library.js";
import {
  addTransfer,
  forgetTransfer,
  getTransfer,
  removeTransfer,
  stopAria2,
  type TransferStatus,
} from "./aria2.js";
import { isDownloadTime } from "./download-hours.js";
import { notify } from "./notify.js";

const POLL_INTERVAL_MS = 500;

export const CANCELLED = "Cancelled by user";

interface Job {
  /** Ends the job early, so it isn't marked as failed */
  abort: AbortController;
  /** Settles once aria2 no longer touches the files */
  finished: Promise<void>;
  bytesDone: number;
  bytesPerSecond: number;
}

// Downloads this process is working on, by download id
const activeJobs = new Map<number, Job>();

/** Unfinished files get a suffix so nothing mistakes them for a usable ZIM */
const partialPath = (filePath: string) => `${filePath}.part`;

/** aria2 keeps track of the finished pieces in a file next to the partial one */
const controlPath = (filePath: string) => `${partialPath(filePath)}.aria2`;

function fileSize(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function updateDownload(id: number, values: Partial<NewDownload>): void {
  db.update(downloads).set(values).where(eq(downloads.id, id)).run();
}

function getDownload(id: number): Download | undefined {
  return db.select().from(downloads).where(eq(downloads.id, id)).get();
}

interface Meta4File {
  fileName: string;
  size: number | null;
  /** Metalink document for aria2, which saves to the partial file name */
  metalink: string;
}

interface Meta4Xml {
  metalink?: {
    file?: {
      "@_name": string;
      size?: string;
      hash?: { "#text": string; "@_type": string }[];
      url?: { "#text": string; "@_priority"?: string }[];
    };
  };
}

/**
 * Read a meta4 file and rebuild it with only what we want aria2 to use:
 * checksums and web mirrors, saved under a file name we control.
 */
export function parseMeta4(xml: string): Meta4File {
  // Checksums per piece let aria2 repair damage without starting over. Large
  // files have tens of thousands, so they are passed on without parsing them.
  const pieces = xml.match(/<pieces [^]*?<\/pieces>/)?.[0] ?? "";
  const isPlain =
    /^<pieces [^<>]*>\s*(?:<hash>[0-9a-f]+<\/hash>\s*)+<\/pieces>$/i.test(pieces);

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    alwaysCreateTextNode: true,
    isArray: (name) => name === "url" || name === "hash",
  });
  const text = (value: string | { "#text": string } | undefined) =>
    typeof value === "object" ? value["#text"] : value;
  const file = (parser.parse(xml.replace(pieces, "")) as Meta4Xml).metalink?.file;

  // basename: the name decides where we write, so it must not contain a path
  const fileName = basename(file?.["@_name"] ?? "");
  const urls = (file?.url ?? []).filter((url) =>
    /^https?:\/\//.test(url["#text"])
  );
  if (!file || !fileName.toLowerCase().endsWith(".zim") || urls.length === 0) {
    throw new Error("Kiwix returned an invalid download description");
  }

  const size = Number(text(file.size)) || null;
  const metalink = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<metalink xmlns="urn:ietf:params:xml:ns:metalink">',
    `<file name="${escapeXml(partialPath(fileName))}">`,
    size ? `<size>${size}</size>` : "",
    ...(file.hash ?? []).map(
      (hash) =>
        `<hash type="${escapeXml(hash["@_type"])}">${escapeXml(hash["#text"])}</hash>`
    ),
    isPlain ? pieces : "",
    ...urls.map(
      (url) =>
        `<url priority="${Number(url["@_priority"]) || 99}">${escapeXml(url["#text"])}</url>`
    ),
    "</file>",
    "</metalink>",
  ].join("\n");

  return { fileName, size, metalink };
}

async function fetchMeta4(url: string): Promise<Meta4File> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 404) {
    throw new Error(
      "Kiwix no longer offers this release. Sync the catalog and download the current one."
    );
  }
  if (!response.ok) {
    throw new Error(
      `Failed to fetch download info: ${response.status} ${response.statusText}`
    );
  }
  return parseMeta4(await response.text());
}

/** While a download runs, its progress is only kept in memory */
function getBytesDone(download: Download): number {
  return Math.max(
    activeJobs.get(download.id)?.bytesDone ?? 0,
    download.bytesDownloaded ?? 0
  );
}

/** Bytes that queued and running downloads still have to write */
function getPendingBytes(exceptBookId: string): number {
  return db
    .select()
    .from(downloads)
    .where(
      and(
        inArray(downloads.status, ["queued", "downloading"]),
        ne(downloads.bookId, exceptBookId)
      )
    )
    .all()
    .reduce(
      (sum, download) =>
        sum + Math.max((download.totalBytes ?? 0) - getBytesDone(download), 0),
      0
    );
}

/** Queue a book for download. Continues a partial file if there is one. */
export async function startDownload(bookId: string): Promise<void> {
  const book = getBookById(bookId);
  if (!book?.url) {
    throw new Error("This book is not available for download");
  }

  const totalBytes = (book.size ?? 0) * 1024; // Catalog sizes are in KB
  const disk = await getDiskSpace(getSetting("downloadFolder"));

  // Nothing below awaits, so two simultaneous requests can't both queue the book
  const existing = getDownloadByBookId(bookId);
  if (existing?.status === "queued" || existing?.status === "downloading") {
    return;
  }

  // A finished download may since have been deleted or moved, so start over
  const filePath =
    existing && existing.status !== "completed" ? existing.filePath : null;

  const done =
    existing && filePath && existsSync(partialPath(filePath))
      ? getBytesDone(existing)
      : 0;
  const required = Math.max(totalBytes - done, 0) + getPendingBytes(bookId);
  if (!hasEnoughSpace(disk.available, required)) {
    throw new Error(
      `Not enough disk space. Required: ${formatBytes(required)} plus 1 GB reserve ` +
        `(including other active downloads), available: ${formatBytes(disk.available)}`
    );
  }

  const values = {
    status: "queued" as const,
    filePath,
    bytesDownloaded: done,
    totalBytes,
    startedAt: new Date(),
    completedAt: null,
    error: null,
  };
  if (existing) {
    updateDownload(existing.id, values);
  } else {
    db.insert(downloads).values({ bookId, ...values }).run();
  }

  processQueue();
}

/**
 * Start queued downloads until the configured limit is reached. Outside the
 * download hours, put running downloads back into the queue instead.
 */
export function processQueue(): void {
  if (shuttingDown) return;

  if (!isDownloadTime()) {
    for (const [id, job] of activeJobs) {
      if (!job.abort.signal.aborted) {
        stopJob(id);
        updateDownload(id, { status: "queued" });
      }
    }
    return;
  }

  const limit = Number(getSetting("maxConcurrentDownloads"));
  const queued = db
    .select()
    .from(downloads)
    .where(eq(downloads.status, "queued"))
    .orderBy(asc(downloads.startedAt), asc(downloads.id))
    .all();

  for (const download of queued) {
    if (activeJobs.size >= limit) return;
    // Paused and resumed so quickly that the old job is still stopping.
    // Its cleanup calls processQueue again.
    if (activeJobs.has(download.id)) continue;

    const job: Job = {
      abort: new AbortController(),
      finished: Promise.resolve(),
      bytesDone: 0,
      bytesPerSecond: 0,
    };
    activeJobs.set(download.id, job);
    updateDownload(download.id, { status: "downloading" });

    job.finished = runDownload(download, job)
      .catch((err: Error) => {
        if (job.abort.signal.aborted) return;
        console.error(`Download ${download.id} failed:`, err.message);
        updateDownload(download.id, {
          status: "failed",
          error: err.message,
          bytesDownloaded: getBytesDone(download),
        });
        const title = getBookById(download.bookId ?? "")?.title ?? "Unknown Book";
        notify("Download failed", `${title}: ${err.message}`);
      })
      .finally(() => {
        activeJobs.delete(download.id);
        processQueue();
      });
  }
}

type CompletedListener = (fileName: string) => Promise<void>;
const completedListeners: CompletedListener[] = [];

/** Run something after a download is complete and part of the library */
export function onDownloadCompleted(listener: CompletedListener): void {
  completedListeners.push(listener);
}

async function runDownload(download: Download, job: Job): Promise<void> {
  const { signal } = job.abort;
  const book = download.bookId ? getBookById(download.bookId) : undefined;
  if (!book?.url) throw new Error("This book is no longer in the catalog");

  const meta4 = await fetchMeta4(book.url);
  if (signal.aborted) return;

  // Continue where the partial file is, even if the download folder has changed
  const filePath =
    download.filePath && basename(download.filePath) === meta4.fileName
      ? download.filePath
      : join(getSetting("downloadFolder"), meta4.fileName);
  const partial = partialPath(filePath);
  updateDownload(download.id, {
    filePath,
    totalBytes: meta4.size ?? download.totalBytes,
  });

  console.log(`Downloading ${meta4.fileName}`);
  await transfer(meta4.metalink, filePath, job);
  if (signal.aborted) return;

  const { size } = await stat(partial);
  if (meta4.size && size !== meta4.size) {
    throw new Error(
      `Downloaded file has the wrong size (${size} instead of ${meta4.size} bytes)`
    );
  }

  await rename(partial, filePath);
  await rm(controlPath(filePath), { force: true });
  updateDownload(download.id, {
    status: "completed",
    bytesDownloaded: size,
    completedAt: new Date(),
  });
  console.log(`Finished ${meta4.fileName}`);
  notify("Download finished", `${book.title} (${formatBytes(size)})`);

  try {
    await scanLibrary();
    for (const listener of completedListeners) await listener(meta4.fileName);
  } catch (err) {
    console.error("Could not update the library:", err);
  }
}

/** Have aria2 download a file. Returns when it is complete or the job aborted. */
async function transfer(
  metalink: string,
  filePath: string,
  job: Job
): Promise<void> {
  // Without a control file, aria2 has to read what is there to know what's
  // missing. That is the case for partial files older versions left behind.
  const checkExisting =
    existsSync(partialPath(filePath)) && !existsSync(controlPath(filePath));
  const gid = await addTransfer(metalink, dirname(filePath), checkExisting);
  const { signal } = job.abort;

  let status: TransferStatus;
  do {
    await sleep(POLL_INTERVAL_MS, undefined, { signal }).catch(() => {});
    if (signal.aborted) return removeTransfer(gid);

    status = await getTransfer(gid);
    job.bytesDone = status.bytesDone;
    job.bytesPerSecond = status.bytesPerSecond;
  } while (status.state === "active" || status.state === "waiting");

  await forgetTransfer(gid);
  if (status.state !== "complete") throw new Error(status.error);
}

/** Stop working on a download and remember how far it got */
function stopJob(id: number): void {
  const job = activeJobs.get(id);
  if (!job) return;
  const download = getDownload(id);
  if (download) updateDownload(id, { bytesDownloaded: getBytesDone(download) });
  job.abort.abort();
}

/** Stop a download but keep the partial file */
export function pauseDownload(id: number): void {
  const download = getDownload(id);
  if (download?.status !== "downloading" && download?.status !== "queued") return;

  stopJob(id);
  updateDownload(id, { status: "paused" });
}

/** Continue a paused or failed download */
export async function resumeDownload(id: number): Promise<void> {
  const download = getDownload(id);
  if (!download?.bookId) throw new Error("Download not found");
  if (download.status === "paused" || download.status === "failed") {
    await startDownload(download.bookId);
  }
}

async function discardPartial(download: Download): Promise<void> {
  // aria2 writes its control file one last time when it stops
  await activeJobs.get(download.id)?.finished;
  if (download.filePath && download.status !== "completed") {
    await rm(partialPath(download.filePath), { force: true });
    await rm(controlPath(download.filePath), { force: true });
  }
}

/** Stop a download and delete its partial file */
export async function cancelDownload(id: number): Promise<void> {
  const download = getDownload(id);
  if (!download || download.status === "completed") return;

  stopJob(id);
  updateDownload(id, {
    status: "failed",
    error: CANCELLED,
    filePath: null,
    bytesDownloaded: 0,
  });
  await discardPartial(download);
}

/** Remove a download from the list. Finished files stay in the library. */
export async function deleteDownload(id: number): Promise<void> {
  const download = getDownload(id);
  if (!download) return;

  stopJob(id);
  db.delete(downloads).where(eq(downloads.id, id)).run();
  await discardPartial(download);
}

/** Pick up downloads that were cut off when the app last stopped */
export function resumeInterruptedDownloads(): void {
  const unfinished = db
    .select()
    .from(downloads)
    .where(ne(downloads.status, "completed"))
    .all();

  for (const { filePath, totalBytes } of unfinished) {
    // Older versions downloaded straight to the final name. The size check
    // keeps a complete file from being mistaken for one of those.
    if (
      filePath &&
      existsSync(filePath) &&
      !existsSync(partialPath(filePath)) &&
      fileSize(filePath) < (totalBytes ?? 0) - 1024
    ) {
      renameSync(filePath, partialPath(filePath));
    }
  }

  db.update(downloads)
    .set({ status: "queued" })
    .where(eq(downloads.status, "downloading"))
    .run();
  processQueue();
}

let shuttingDown = false;

/** Stop all downloads in a way that lets them continue on the next start */
export async function stopAllDownloads(): Promise<void> {
  shuttingDown = true;
  for (const id of activeJobs.keys()) stopJob(id);
  await stopAria2();
}

export interface DownloadView extends Download {
  title: string;
  percentage: number;
  bytesPerSecond: number | null;
  secondsLeft: number | null;
}

function toView(download: Download, title: string | null): DownloadView {
  const total = download.totalBytes ?? 0;
  const done = getBytesDone(download);
  const speed =
    download.status === "downloading"
      ? (activeJobs.get(download.id)?.bytesPerSecond ?? 0)
      : 0;

  return {
    ...download,
    title: title ?? "Unknown Book",
    bytesDownloaded: done,
    percentage: total > 0 ? Math.min((done / total) * 100, 100) : 0,
    bytesPerSecond: speed > 0 ? speed : null,
    secondsLeft: speed > 0 && total > 0 ? Math.max(total - done, 0) / speed : null,
  };
}

/** All downloads, newest first */
export function getDownloads(): DownloadView[] {
  return db
    .select({ download: downloads, title: catalogBooks.title })
    .from(downloads)
    .leftJoin(catalogBooks, eq(downloads.bookId, catalogBooks.id))
    .orderBy(desc(downloads.startedAt), desc(downloads.id))
    .all()
    .map(({ download, title }) => toView(download, title));
}

/** Downloads that are running, waiting or paused */
export function countActiveDownloads(): number {
  const row = db
    .select({ count: count() })
    .from(downloads)
    .where(inArray(downloads.status, ["queued", "downloading", "paused"]))
    .get();
  return row?.count ?? 0;
}

export function getDownloadByBookId(bookId: string): DownloadView | null {
  const row = db
    .select({ download: downloads, title: catalogBooks.title })
    .from(downloads)
    .leftJoin(catalogBooks, eq(downloads.bookId, catalogBooks.id))
    .where(eq(downloads.bookId, bookId))
    .get();
  return row ? toView(row.download, row.title) : null;
}
