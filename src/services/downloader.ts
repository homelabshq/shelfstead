import { spawn, type ChildProcess } from "child_process";
import {
  db,
  catalogBooks,
  downloads,
  type Download,
  type NewDownload,
} from "../db/index.js";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { existsSync, renameSync, statSync } from "fs";
import { mkdir, rename, rm, stat } from "fs/promises";
import { basename, join } from "path";
import { XMLParser } from "fast-xml-parser";
import { getSetting } from "./settings.js";
import { formatBytes, getDiskSpace, hasEnoughSpace } from "./disk.js";
import { getBookById } from "./catalog.js";
import { scanLibrary } from "./library.js";

const MAX_MIRRORS = 5;

// Mirror speeds easily differ by a factor of ten, so it pays off to compare
// them first unless the file is small
const PROBE_MIN_FILE_SIZE = 100 * 1024 * 1024;
const PROBE_BYTES = 10 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 6000;

interface Job {
  child: ChildProcess | null;
  /** Set when the user or a shutdown ends the job, so it isn't marked as failed */
  stopped: boolean;
  startedAt: number;
  startBytes: number;
}

// Downloads this process is working on, by download id
const activeJobs = new Map<number, Job>();

/** Unfinished files get a suffix so nothing mistakes them for a usable ZIM */
const partialPath = (filePath: string) => `${filePath}.part`;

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
  urls: string[]; // Best mirror first
}

export function parseMeta4(xml: string): Meta4File {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    parseTagValue: false,
    isArray: (name) => name === "url",
  });
  type Url = string | { "#text": string; "@_priority"?: string };
  const file = parser.parse(xml)?.metalink?.file as
    | { "@_name": string; size?: string; url?: Url[] }
    | undefined;

  const mirrors = (file?.url ?? [])
    .map((url) =>
      typeof url === "string"
        ? { url, priority: 99 }
        : { url: url["#text"], priority: Number(url["@_priority"] ?? 99) }
    )
    .filter(({ url }) => /^https?:\/\//.test(url))
    .sort((a, b) => a.priority - b.priority);

  // basename: the name decides where we write, so it must not contain a path
  const fileName = basename(file?.["@_name"] ?? "");
  if (!fileName.toLowerCase().endsWith(".zim") || mirrors.length === 0) {
    throw new Error("Kiwix returned an invalid download description");
  }

  return {
    fileName,
    size: Number(file?.size) || null,
    urls: mirrors.map(({ url }) => url),
  };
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

/** Load the start of the file from every mirror and put the fastest first */
export async function rankMirrors(urls: string[]): Promise<string[]> {
  const results = await Promise.all(
    urls.map(async (url) => {
      const startedAt = Date.now();
      let bytes = 0;
      try {
        const response = await fetch(url, {
          headers: { Range: `bytes=0-${PROBE_BYTES - 1}` },
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        if (response.ok && response.body) {
          for await (const chunk of response.body) {
            bytes += chunk.length;
            if (bytes >= PROBE_BYTES) break;
          }
        }
      } catch {
        // Timed out or failed: what arrived until then still counts
      }
      return { url, speed: bytes / Math.max(Date.now() - startedAt, 1) };
    })
  );
  results.sort((a, b) => b.speed - a.speed);
  console.log(
    "Mirror speeds:",
    results
      .map(({ url, speed }) => `${new URL(url).host} ${formatBytes(speed * 1000)}/s`)
      .join(", ")
  );
  return results.map(({ url }) => url);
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
    .reduce((sum, download) => {
      const done = download.filePath
        ? fileSize(partialPath(download.filePath))
        : 0;
      return sum + Math.max((download.totalBytes ?? 0) - done, 0);
    }, 0);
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

  const done = filePath ? fileSize(partialPath(filePath)) : 0;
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

/** Start queued downloads until the configured limit is reached */
export function processQueue(): void {
  const limit = Number(getSetting("maxConcurrentDownloads"));
  const queued = db
    .select()
    .from(downloads)
    .where(eq(downloads.status, "queued"))
    .orderBy(asc(downloads.startedAt), asc(downloads.id))
    .all();

  for (const download of queued) {
    if (activeJobs.size >= limit) return;
    // Paused and resumed so quickly that the old wget hasn't exited yet.
    // Its cleanup calls processQueue again.
    if (activeJobs.has(download.id)) continue;

    const job: Job = { child: null, stopped: false, startedAt: 0, startBytes: 0 };
    activeJobs.set(download.id, job);
    updateDownload(download.id, { status: "downloading" });

    runDownload(download, job)
      .catch((err: Error) => {
        if (job.stopped) return;
        console.error(`Download ${download.id} failed:`, err.message);
        updateDownload(download.id, { status: "failed", error: err.message });
      })
      .finally(() => {
        activeJobs.delete(download.id);
        if (!shuttingDown) processQueue();
      });
  }
}

async function runDownload(download: Download, job: Job): Promise<void> {
  const book = download.bookId ? getBookById(download.bookId) : undefined;
  if (!book?.url) throw new Error("This book is no longer in the catalog");

  const meta4 = await fetchMeta4(book.url);
  if (job.stopped) return;

  // Continue where the partial file is, even if the download folder has changed
  const filePath =
    download.filePath && basename(download.filePath) === meta4.fileName
      ? download.filePath
      : join(getSetting("downloadFolder"), meta4.fileName);
  const partial = partialPath(filePath);
  const totalBytes = meta4.size ?? download.totalBytes;
  updateDownload(download.id, { filePath, totalBytes });

  let mirrors = meta4.urls;
  if ((totalBytes ?? 0) - fileSize(partial) >= PROBE_MIN_FILE_SIZE) {
    mirrors = await rankMirrors(mirrors);
    if (job.stopped) return;
  }

  job.startBytes = fileSize(partial);
  job.startedAt = Date.now();

  let error: string | null = null;
  for (const url of mirrors.slice(0, MAX_MIRRORS)) {
    console.log(`Downloading ${meta4.fileName} from ${new URL(url).host}`);
    error = await runWget(url, partial, job);
    if (job.stopped) return;
    if (!error) break;
    console.warn(`Mirror failed: ${error}`);
  }
  if (error) throw new Error(error);

  const { size } = await stat(partial);
  if (meta4.size && size !== meta4.size) {
    // An oversized file can't be continued, so make sure a retry starts fresh
    if (size > meta4.size) await rm(partial, { force: true });
    throw new Error(
      `Downloaded file has the wrong size (${size} instead of ${meta4.size} bytes)`
    );
  }
  if (job.stopped) return;

  await rename(partial, filePath);
  updateDownload(download.id, {
    status: "completed",
    bytesDownloaded: size,
    completedAt: new Date(),
  });
  console.log(`Finished ${meta4.fileName}`);

  await scanLibrary().catch((err) =>
    console.error("Could not update the library:", err)
  );
}

/** Resolves to an error message, or null on success */
function runWget(url: string, output: string, job: Job): Promise<string | null> {
  return new Promise((resolve) => {
    const wget = spawn(
      "wget",
      ["-c", "-nv", "--tries=3", "--timeout=30", "-O", output, "--", url],
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    job.child = wget;

    let log = "";
    wget.stderr.on("data", (data: Buffer) => {
      log = (log + data.toString()).slice(-2000);
    });

    wget.on("error", (err) => resolve(`Could not run wget: ${err.message}`));
    wget.on("close", (code) => {
      job.child = null;
      const reason = log
        .trim()
        .split("\n")
        .pop()
        ?.replace(/^\d{4}-\d{2}-\d{2} [\d:]+ /, ""); // wget's own timestamp
      resolve(
        code === 0 ? null : reason || `wget exited with code ${code ?? "unknown"}`
      );
    });
  });
}

function stopJob(id: number): void {
  const job = activeJobs.get(id);
  if (job) {
    job.stopped = true;
    job.child?.kill("SIGTERM");
  }
}

/**
 * Stop wget but keep the partial file. Unlike suspending the process, this
 * survives restarts and doesn't hold a mirror connection open.
 */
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
  if (download.filePath && download.status !== "completed") {
    await rm(partialPath(download.filePath), { force: true });
  }
}

/** Stop a download and delete its partial file */
export async function cancelDownload(id: number): Promise<void> {
  const download = getDownload(id);
  if (!download || download.status === "completed") return;

  stopJob(id);
  updateDownload(id, {
    status: "failed",
    error: "Cancelled by user",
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

/** Stop all wget processes; the downloads continue on the next start */
export function stopAllDownloads(): void {
  shuttingDown = true;
  for (const id of activeJobs.keys()) stopJob(id);
}

export interface DownloadView extends Download {
  title: string;
  percentage: number;
  bytesPerSecond: number | null;
  secondsLeft: number | null;
}

function toView(download: Download, title: string | null): DownloadView {
  const total = download.totalBytes ?? 0;
  const done =
    download.status !== "completed" && download.filePath
      ? fileSize(partialPath(download.filePath))
      : (download.bytesDownloaded ?? 0);

  const job = activeJobs.get(download.id);
  const elapsed = job?.startedAt ? (Date.now() - job.startedAt) / 1000 : 0;
  const speed =
    job && download.status === "downloading" && elapsed > 2
      ? (done - job.startBytes) / elapsed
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

export function getDownloadByBookId(bookId: string): DownloadView | null {
  const row = db
    .select({ download: downloads, title: catalogBooks.title })
    .from(downloads)
    .leftJoin(catalogBooks, eq(downloads.bookId, catalogBooks.id))
    .where(eq(downloads.bookId, bookId))
    .get();
  return row ? toView(row.download, row.title) : null;
}
