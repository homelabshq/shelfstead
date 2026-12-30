import {
  db,
  catalogBooks,
  downloads,
  type Download,
  type NewDownload,
} from "../db/index.js";
import { and, asc, count, desc, eq, inArray, isNull, lte, max, ne, or } from "drizzle-orm";
import { existsSync, renameSync, statSync } from "fs";
import { link, rename, rm, stat } from "fs/promises";
import { basename, dirname, join } from "path";
import { setTimeout as sleep } from "timers/promises";
import { XMLParser } from "fast-xml-parser";
import { escapeXml } from "./xml.js";
import { getSetting } from "./settings.js";
import { formatBytes, getDiskSpace, hasEnoughSpace } from "./disk.js";
import { bookColumns, getBookById, isLinkedBook, LINK_PREFIX } from "./catalog.js";
import { getLinkInfo } from "./link-info.js";
import { isIntactZim } from "./zim-file.js";
import { scanLibrary } from "./library.js";
import {
  addTransfer,
  forgetTransfer,
  getMirrorSpeeds,
  getTransfer,
  removeTransfer,
  stopAria2,
  type TransferStatus,
} from "./aria2.js";
import {
  findFaster,
  findFastest,
  getTorrentMirrors,
  hostName,
  isWorthTesting,
  withoutSlow,
} from "./mirrors.js";
import { TemporaryError } from "./temporary-error.js";
import { isDownloadTime } from "./download-hours.js";
import { notify } from "./notify.js";

const POLL_INTERVAL_MS = 500;

const MINUTE = 60_000;

/** The tests of the app shorten these */
export const timing = {
  /** How often running downloads look for faster mirrors */
  mirrorCheckMs: 5 * MINUTE,
  /** Waits before a failed download is tried again, until it is given up */
  retryMs: [1, 5, 15, 60, 180].map((minutes) => minutes * MINUTE),
};

export const CANCELLED = "Cancelled by user";

interface Job {
  /** Ends the job early, so it isn't marked as failed */
  abort: AbortController;
  /** Settles once aria2 no longer touches the files */
  finished: Promise<void>;
  bytesDone: number;
  bytesPerSecond: number;
  /** Set while the complete file is being checked: how far that is */
  bytesChecked: number | null;
  /** Host names of the mirrors in use */
  mirrors: string[];
  /** Finding out which mirrors are fast */
  isTesting: boolean;
  /** Whether there are other mirrors to test */
  canTest: boolean;
  /** Stops the transfer to continue with these mirrors, or to test all first */
  next: string[] | "test" | null;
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

export interface DownloadInfo {
  fileName: string;
  size: number | null;
  /** Metalink document for aria2, which saves to the partial file name */
  metalink: string;
  /** Addresses in that document */
  urls: string[];
  /** Addresses to choose the fastest from */
  mirrors: string[];
  /** Torrent file that lists more of them */
  torrent: string | null;
  /** The same document, but with these addresses */
  metalinkFor: (urls: string[]) => string;
  /** Whether aria2 can tell if the file is intact */
  hasChecksum: boolean;
}

interface MetalinkParts {
  fileName: string;
  size: number | null;
  hashes: { type: string; value: string }[];
  /** <pieces> element, as is */
  pieces: string;
  /** Best first */
  urls: string[];
  /** Addresses to choose the fastest from, if not the ones above */
  mirrors?: string[];
}

function createDownloadInfo(parts: MetalinkParts): DownloadInfo {
  const { fileName, size, hashes, pieces, urls } = parts;
  const metalinkFor = (addresses: string[]) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<metalink xmlns="urn:ietf:params:xml:ns:metalink">',
    `<file name="${escapeXml(partialPath(fileName))}">`,
    size ? `<size>${size}</size>` : "",
    ...hashes.map(
      ({ type, value }) =>
        `<hash type="${escapeXml(type)}">${escapeXml(value)}</hash>`
    ),
    pieces,
    ...addresses.map(
      (url, i) => `<url priority="${i + 1}">${escapeXml(url)}</url>`
    ),
    "</file>",
    "</metalink>",
  ].join("\n");
  return {
    fileName,
    size,
    metalink: metalinkFor(urls),
    urls,
    torrent: null,
    mirrors: parts.mirrors ?? urls,
    metalinkFor,
    hasChecksum: hashes.length > 0,
  };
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
export function parseMeta4(xml: string): DownloadInfo {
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

  return createDownloadInfo({
    fileName,
    size: Number(text(file.size)) || null,
    hashes: (file.hash ?? []).map((hash) => ({
      type: hash["@_type"],
      value: hash["#text"],
    })),
    pieces: isPlain ? pieces : "",
    urls: urls
      .map((url) => ({
        priority: Number(url["@_priority"]) || 99,
        url: url["#text"],
      }))
      .sort((a, b) => a.priority - b.priority)
      .map(({ url }) => url),
  });
}

async function fetchMeta4(url: string): Promise<DownloadInfo> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(
    (err: Error) => {
      const cause = (err.cause as Error | undefined)?.message || err.message;
      throw new TemporaryError(`Kiwix can't be reached: ${cause}`);
    }
  );
  if (response.status === 404) {
    throw new Error(
      "Kiwix no longer offers this release. Sync the catalog and download the current one."
    );
  }
  if (!response.ok) {
    throw new TemporaryError(
      `Failed to fetch download info: ${response.status} ${response.statusText}`
    );
  }
  return {
    ...parseMeta4(await response.text()),
    torrent: url.replace(/\.meta4$/, ".torrent"),
  };
}

/** Find out how to download the file behind a catalog entry or a link */
export async function getDownloadInfo(url: string): Promise<DownloadInfo> {
  if (new URL(url).pathname.endsWith(".meta4")) return fetchMeta4(url);

  const { fileName, size, sha1, mirrors } = await getLinkInfo(url);
  return createDownloadInfo({
    fileName,
    size,
    hashes: sha1 ? [{ type: "sha-1", value: sha1 }] : [],
    pieces: "",
    urls: [url],
    mirrors,
  });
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
    if (existing.retryAt) {
      updateDownload(existing.id, { retryAt: null });
      processQueue();
    }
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
    priority: 0,
    attempts: 0,
    retryAt: null,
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
    .where(
      and(
        eq(downloads.status, "queued"),
        or(isNull(downloads.retryAt), lte(downloads.retryAt, new Date()))
      )
    )
    .orderBy(desc(downloads.priority), asc(downloads.startedAt), asc(downloads.id))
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
      bytesChecked: null,
      mirrors: [],
      isTesting: false,
      canTest: false,
      next: null,
    };
    activeJobs.set(download.id, job);
    updateDownload(download.id, { status: "downloading", error: null, retryAt: null });

    job.finished = runDownload(download, job)
      .catch((err: Error) => {
        if (!job.abort.signal.aborted) handleFailure(download, err);
      })
      .finally(() => {
        activeJobs.delete(download.id);
        processQueue();
      });
  }
}

/** Try a download again later if that can help, or else give it up */
function handleFailure(download: Download, err: Error): void {
  console.error(`Download ${download.id} failed:`, err.message);
  const bytesDownloaded = getBytesDone(getDownload(download.id) ?? download);
  // Only count failures in a row: large files can take days
  const hasProgress = bytesDownloaded > (download.bytesDownloaded ?? 0);
  const attempts = hasProgress ? 0 : download.attempts;
  const wait = err instanceof TemporaryError ? timing.retryMs[attempts] : undefined;

  updateDownload(download.id, {
    status: wait === undefined ? "failed" : "queued",
    error: err.message,
    bytesDownloaded,
    attempts: attempts + 1,
    retryAt: wait === undefined ? null : new Date(Date.now() + wait),
  });
  if (wait !== undefined) return;

  const title = getBookById(download.bookId ?? "")?.title ?? "Unknown Book";
  notify("Download failed", `${title}: ${err.message}`);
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

  const info = await getDownloadInfo(book.url);
  if (signal.aborted) return;

  // Continue where the partial file is, even if the download folder has changed
  const filePath =
    download.filePath && basename(download.filePath) === info.fileName
      ? download.filePath
      : join(getSetting("downloadFolder"), info.fileName);
  // Links can lead to different files of the same name
  const isTaken = db
    .select({ id: downloads.id })
    .from(downloads)
    .where(
      and(
        eq(downloads.filePath, filePath),
        ne(downloads.id, download.id),
        ne(downloads.status, "completed")
      )
    )
    .get();
  if (isTaken) {
    throw new Error(`There is already a download of a file named ${info.fileName}`);
  }
  // The names of linked files are up to others, so never replace anything
  const isLinked = isLinkedBook(book);
  if (isLinked && existsSync(filePath)) {
    throw new Error(`There is already a file named ${info.fileName}`);
  }

  // A link can lead to another file than when the partial one was started
  const sizeInKb = Math.ceil((info.size ?? 0) / 1024);
  const hasChanged = isLinked && sizeInKb !== book.size;
  if (hasChanged) {
    db.update(catalogBooks)
      .set({ size: sizeInKb })
      .where(eq(catalogBooks.id, book.id))
      .run();
  }
  if (download.filePath && (hasChanged || download.filePath !== filePath)) {
    await deletePartial(download);
  }

  const partial = partialPath(filePath);
  updateDownload(download.id, {
    filePath,
    totalBytes: info.size ?? download.totalBytes,
  });

  // aria2 deletes its control file when the transfer is complete. It can't
  // continue without one if there is no checksum to compare the file with.
  let isTransferred = false;
  if (!info.hasChecksum && existsSync(partial) && !existsSync(controlPath(filePath))) {
    isTransferred = fileSize(partial) === info.size;
    if (!isTransferred) await deletePartial({ ...download, filePath });
  }

  if (!isTransferred) {
    console.log(`Downloading ${info.fileName}`);
    await transferFromFastest(info, filePath, job);
    if (signal.aborted) return;
  }

  const { size } = await stat(partial);
  if (info.size && size !== info.size) {
    throw new Error(
      `Downloaded file has the wrong size (${size} instead of ${info.size} bytes)`
    );
  }

  if (!info.hasChecksum) {
    const isIntact = await isIntactZim(partial, signal, (bytesDone) => {
      job.bytesChecked = bytesDone;
    });
    if (signal.aborted) return;
    if (!isIntact) {
      await deletePartial({ ...download, filePath });
      // Whatever gets that name from now on isn't ours
      updateDownload(download.id, { filePath: null });
      job.bytesDone = 0;
      throw new Error("The downloaded file is damaged. Try again to start over.");
    }
  }

  if (isLinked) {
    await moveWithoutReplacing(partial, filePath);
  } else {
    await rename(partial, filePath);
  }
  await rm(controlPath(filePath), { force: true });
  updateDownload(download.id, {
    status: "completed",
    bytesDownloaded: size,
    completedAt: new Date(),
  });
  console.log(`Finished ${info.fileName}`);
  notify("Download finished", `${book.title} (${formatBytes(size)})`);

  try {
    await scanLibrary();
    // A linked file must not make automatic updates delete anything
    if (isLinked) return;
    for (const listener of completedListeners) await listener(info.fileName);
  } catch (err) {
    console.error("Could not update the library:", err);
  }
}

/** Rename a file, but fail if there is one of the new name by now */
async function moveWithoutReplacing(from: string, to: string): Promise<void> {
  const alreadyThere = `There is already a file named ${basename(to)}`;
  try {
    await link(from, to);
  } catch (err) {
    // Some network and USB drives don't support hard links
    if ((err as NodeJS.ErrnoException).code === "EEXIST" || existsSync(to)) {
      throw new Error(alreadyThere);
    }
    await rename(from, to);
    return;
  }
  await rm(from);
}

/** Download a file from the mirrors that are fastest at the moment */
async function transferFromFastest(
  info: DownloadInfo,
  filePath: string,
  job: Job
): Promise<void> {
  const { fileName, torrent } = info;
  const size = info.size ?? 0;
  const { signal } = job.abort;
  const isLarge = isWorthTesting(size);

  let { mirrors } = info;
  if (isLarge && torrent) {
    mirrors = [
      ...new Set([...mirrors, ...(await getTorrentMirrors(torrent, fileName, signal))]),
    ];
  }
  job.canTest = isLarge && mirrors.length > 1;

  const testMirrors = async (forceTest: boolean): Promise<string[]> => {
    job.isTesting = true;
    job.bytesPerSecond = 0;
    const fastest = await findFastest(mirrors, size, signal, forceTest);
    job.isTesting = false;
    return fastest;
  };
  let used = job.canTest ? await testMirrors(false) : withoutSlow(mirrors);

  const lookForFaster = async (gid: string, ended: AbortSignal): Promise<void> => {
    // The tests would exceed the limit, and it may be what slows us down
    if (!job.canTest || Number(getSetting("speedLimit")) > 0) return;
    const faster = await findFaster(used, mirrors, size, ended, () =>
      getMirrorSpeeds(gid)
    );
    if (!ended.aborted) job.next ??= faster;
  };

  while (used.length > 0 && !signal.aborted) {
    job.mirrors = used.map(hostName);
    console.log(`Using ${job.mirrors.join(", ")} for ${fileName}`);
    try {
      const isComplete = await transfer(
        info.metalinkFor(used),
        filePath,
        job,
        lookForFaster
      );
      if (isComplete) return;
    } catch (err) {
      if (signal.aborted) return;
      console.warn(`Trying all mirrors: ${(err as Error).message}`);
      break;
    }
    const { next } = job;
    job.next = null;
    if (next === "test") used = await testMirrors(true);
    else if (next) used = next;
  }
  if (signal.aborted) return;

  job.canTest = false;
  job.next = null;
  job.mirrors = info.urls.map(hostName);
  await transfer(info.metalink, filePath, job);
}

/**
 * Have aria2 download a file. Returns whether it is complete, which it isn't if
 * the job was aborted or is to continue with other mirrors.
 */
async function transfer(
  metalink: string,
  filePath: string,
  job: Job,
  lookForFaster?: (gid: string, ended: AbortSignal) => Promise<void>
): Promise<boolean> {
  // Without a control file, aria2 has to read what is there to know what's
  // missing. That is the case for partial files older versions left behind.
  const checkExisting =
    existsSync(partialPath(filePath)) && !existsSync(controlPath(filePath));
  const gid = await addTransfer(metalink, dirname(filePath), checkExisting);
  const { signal } = job.abort;

  const ended = new AbortController();
  let nextCheck = Date.now() + timing.mirrorCheckMs;
  let status: TransferStatus;
  try {
    do {
      await sleep(POLL_INTERVAL_MS, undefined, { signal }).catch(() => {});
      if (signal.aborted || job.next) {
        await removeTransfer(gid);
        return false;
      }

      status = await getTransfer(gid);
      if (status.isChecking) {
        job.bytesChecked = status.bytesDone;
      } else {
        job.bytesChecked = null;
        job.bytesDone = status.bytesDone;
      }
      job.bytesPerSecond = status.bytesPerSecond;

      if (lookForFaster && !status.isChecking && Date.now() >= nextCheck) {
        nextCheck = Date.now() + timing.mirrorCheckMs;
        lookForFaster(gid, ended.signal).catch(() => {}); // The transfer just ended
      }
    } while (status.state === "active" || status.state === "waiting");
  } finally {
    ended.abort();
  }

  await forgetTransfer(gid);
  if (status.state !== "complete") throw status.error;
  return true;
}

/** Test the mirrors of a running download again and continue with the fastest */
export function retestMirrors(id: number): void {
  const job = activeJobs.get(id);
  if (job?.canTest && !job.isTesting) job.next = "test";
}

/** Start a queued download before all other queued ones */
export function moveToFront(id: number): void {
  const row = db
    .select({ highest: max(downloads.priority) })
    .from(downloads)
    .where(eq(downloads.status, "queued"))
    .get();
  db.update(downloads)
    .set({ priority: (row?.highest ?? 0) + 1 })
    .where(and(eq(downloads.id, id), eq(downloads.status, "queued")))
    .run();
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
  updateDownload(id, { status: "paused", error: null, retryAt: null });
}

/** Continue a paused or failed download, or one that waits for its next try */
export async function resumeDownload(id: number): Promise<void> {
  const download = getDownload(id);
  if (!download?.bookId) throw new Error("Download not found");
  if (["paused", "failed", "queued"].includes(download.status)) {
    await startDownload(download.bookId);
  }
}

/** Delete what has been downloaded so far */
async function deletePartial({ id, filePath }: Download): Promise<void> {
  if (!filePath) return;
  await rm(partialPath(filePath), { force: true });
  await rm(controlPath(filePath), { force: true });
  updateDownload(id, { bytesDownloaded: 0 });
}

async function discardPartial(download: Download): Promise<void> {
  // aria2 writes its control file one last time when it stops
  await activeJobs.get(download.id)?.finished;
  if (download.status !== "completed") await deletePartial(download);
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
    retryAt: null,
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

  for (const { bookId, filePath, totalBytes } of unfinished) {
    // Older versions downloaded straight to the final name. The size check
    // keeps a complete file from being mistaken for one of those.
    if (
      filePath &&
      !bookId?.startsWith(LINK_PREFIX) && // Never existed in those versions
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
  hasIcon: boolean;
  /** The percentage is about checking the file instead of downloading it */
  isChecking: boolean;
  percentage: number;
  bytesPerSecond: number | null;
  secondsLeft: number | null;
  /** Host names of the mirrors in use */
  mirrors: string[];
  isTestingMirrors: boolean;
  canTestMirrors: boolean;
}

const viewColumns = {
  download: downloads,
  title: catalogBooks.title,
  hasIcon: bookColumns.hasIcon,
};

function toView(row: {
  download: Download;
  title: string | null;
  hasIcon: number;
}): DownloadView {
  const { download, title } = row;
  const job =
    download.status === "downloading" ? activeJobs.get(download.id) : undefined;
  const total = download.totalBytes ?? 0;
  const done = getBytesDone(download);
  const checked = job?.bytesChecked ?? null;
  const speed = job?.bytesPerSecond ?? 0;

  return {
    ...download,
    title: title ?? "Unknown Book",
    hasIcon: Boolean(row.hasIcon),
    isChecking: checked !== null,
    bytesDownloaded: done,
    percentage: total > 0 ? Math.min(((checked ?? done) / total) * 100, 100) : 0,
    bytesPerSecond: speed > 0 ? speed : null,
    secondsLeft: speed > 0 && total > 0 ? Math.max(total - done, 0) / speed : null,
    mirrors: job?.mirrors ?? [],
    isTestingMirrors: job?.isTesting ?? false,
    canTestMirrors: Boolean(job?.canTest && !job.isTesting && checked === null),
  };
}

/** All downloads, newest first */
export function getDownloads(): DownloadView[] {
  return db
    .select(viewColumns)
    .from(downloads)
    .leftJoin(catalogBooks, eq(downloads.bookId, catalogBooks.id))
    .orderBy(desc(downloads.startedAt), desc(downloads.id))
    .all()
    .map(toView);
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
    .select(viewColumns)
    .from(downloads)
    .leftJoin(catalogBooks, eq(downloads.bookId, catalogBooks.id))
    .where(eq(downloads.bookId, bookId))
    .get();
  return row ? toView(row) : null;
}
