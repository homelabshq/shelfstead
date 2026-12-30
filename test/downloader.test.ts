import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { db, downloads, localZims } from "../src/db/index.js";
import { eq } from "drizzle-orm";
import { setAutoUpdateMode, startAutoUpdates } from "../src/services/auto-update.js";
import { syncCatalogFromXml } from "../src/services/catalog.js";
import { isDownloadTime } from "../src/services/download-hours.js";
import { getAllSettings, saveSettings } from "../src/services/settings.js";
import {
  CANCELLED,
  cancelDownload,
  deleteDownload,
  getDownloadByBookId,
  getDownloads,
  moveToFront,
  parseMeta4,
  pauseDownload,
  processQueue,
  resumeDownload,
  resumeInterruptedDownloads,
  startDownload,
  stopAllDownloads,
  timing,
} from "../src/services/downloader.js";
import { getLocalLibrary, scanLibrary } from "../src/services/library.js";

// Starts like a ZIM file, so it ends up in the library file for kiwix-serve
const CONTENT = Buffer.alloc(300_000, "zim");
CONTENT.writeUInt32LE(72173914, 0);
const PIECE = 100_000;
const sha1 = (data: Buffer) => createHash("sha1").update(data).digest("hex");
const PIECES = [0, 1, 2]
  .map((i) => `<hash>${sha1(CONTENT.subarray(i * PIECE, (i + 1) * PIECE))}</hash>`)
  .join("");

const rangeRequests: string[] = [];
let isKiwixDown = false;
/** Files in the order their downloads started */
const startOrder: string[] = [];

/**
 * Serves <name>.zim.meta4 and the files. "slow" files trickle until resumed. The
 * preferred mirror under "bad/" doesn't have the file, or damages it for
 * "damaged" files. For "hopeless" files, all mirrors do. The mirrors have
 * different host names because aria2 gives up on hosts, not on single URLs.
 */
const server = createServer((req, res) => {
  const path = req.url!.slice(1);
  const { port } = server.address() as AddressInfo;

  if (path.endsWith(".meta4")) {
    const name = path.replace(".meta4", "");
    startOrder.push(name);
    const size = name.startsWith("wrongsize") ? CONTENT.length + 5 : CONTENT.length;
    if (name.startsWith("flaky") && isKiwixDown) return res.writeHead(503).end();
    if (name.startsWith("gone")) return res.writeHead(404).end();
    return res.end(
      `<metalink><file name="${name}"><size>${size}</size>` +
        `<hash type="sha-1">${sha1(CONTENT)}</hash>` +
        `<pieces length="${PIECE}" type="sha-1">${PIECES}</pieces>` +
        `<url priority="2">http://localhost:${port}/${name}</url>` +
        `<url priority="1">http://127.0.0.1:${port}/bad/${name}</url></file></metalink>`
    );
  }
  const damaged =
    path.startsWith("bad/damaged") || path.replace("bad/", "").startsWith("hopeless");
  if (path.startsWith("bad/") && !damaged) return res.writeHead(404).end();

  const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
  const start = Number(range?.[1] ?? 0);
  const end = range?.[2] ? Number(range[2]) + 1 : CONTENT.length;
  if (range) rangeRequests.push(`${path}:${start}`);
  if (start >= CONTENT.length) return res.writeHead(416).end();
  res.writeHead(range ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Length": end - start,
    ...(range && { "Content-Range": `bytes ${start}-${end - 1}/${CONTENT.length}` }),
  });

  if (damaged) return res.end(Buffer.alloc(end - start, "bad"));
  if (!path.startsWith("slow") || start > 0) return res.end(CONTENT.subarray(start, end));
  let sent = 0;
  const timer = setInterval(() => {
    res.write(CONTENT.subarray(sent, (sent += 1000)));
    if (sent >= CONTENT.length) res.end();
  }, 20);
  res.on("close", () => clearInterval(timer));
});

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 750; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting: ${what}`);
}

const status = (id: string) => getDownloadByBookId(id)?.status;
const file = (id: string) => join(zimFolder, `${id}_2026-01.zim`);
const partSize = (id: string) =>
  statSync(`${file(id)}.part`, { throwIfNoEntry: false })?.size ?? 0;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mkdir(zimFolder, { recursive: true });
  syncCatalogFromXml(
    catalogXml(
      ["fast", "slow1", "slow2", "slow3", "third", "gone", "wrongsize", "legacy", "damaged", "hopeless", "huge", "auto", "flaky", "slow4", "slow5", "last1", "last2"].map(
        (id) => ({
          id,
          file: `${id}_2026-01.zim`,
          baseUrl,
          sizeKb: id === "huge" ? 1e13 : Math.floor(CONTENT.length / 1024),
        })
      )
    )
  );
});

after(async () => {
  await stopAllDownloads();
  server.closeAllConnections();
  server.close();
});

test("falls back to another mirror and adds the file to the library", async () => {
  await startDownload("fast");
  await until(() => getLocalLibrary().length === 1, "library entry");
  assert.equal(status("fast"), "completed");
  assert.deepEqual(await readFile(file("fast")), CONTENT);
  assert.equal(existsSync(`${file("fast")}.part`), false);
});

test("pause keeps the partial file and resume continues it", async () => {
  await startDownload("slow1");
  await until(() => partSize("slow1") > 0, "first bytes");
  await scanLibrary();
  assert.equal(getLocalLibrary().length, 1, "partial file is not in the library");

  const id = getDownloadByBookId("slow1")!.id;
  pauseDownload(id);
  assert.equal(status("slow1"), "paused");
  await resumeDownload(id); // Immediately, while the old wget is still exiting
  await until(() => status("slow1") === "completed", "resumed download");
  assert.deepEqual(await readFile(file("slow1")), CONTENT);
  assert.ok(rangeRequests.some((r) => r.startsWith("slow1") && !r.endsWith(":0")));
});

test("runs two downloads at a time; cancel frees a slot and removes the partial", async () => {
  await startDownload("slow2");
  await startDownload("slow3");
  await startDownload("third");
  await until(() => partSize("slow2") > 0 && partSize("slow3") > 0, "both running");
  assert.equal(status("third"), "queued");

  await cancelDownload(getDownloadByBookId("slow2")!.id);
  await until(() => status("third") === "completed", "queued download");
  assert.equal(existsSync(`${file("slow2")}.part`), false);
  assert.equal(getDownloadByBookId("slow2")?.error, "Cancelled by user");

  assert.equal(existsSync(`${file("slow2")}.part.aria2`), false);

  await deleteDownload(getDownloadByBookId("slow3")!.id);
  assert.equal(getDownloadByBookId("slow3"), null);
  assert.equal(existsSync(`${file("slow3")}.part`), false);
});

test("reports why a download failed", async () => {
  await startDownload("gone");
  await until(() => status("gone") === "failed", "failure without another try");
  const waits = timing.retryMs;
  timing.retryMs = [];
  await startDownload("wrongsize");
  await until(() => status("wrongsize") === "failed", "failure");
  timing.retryMs = waits;
  assert.match(getDownloadByBookId("gone")!.error!, /no longer offers/);
  assert.match(getDownloadByBookId("wrongsize")!.error!, /No server/);
  await assert.rejects(startDownload("huge"), /Not enough disk space/);
});

test("tries again by itself after a problem that may go away", async () => {
  const waits = timing.retryMs;
  timing.retryMs = [60_000, 60_000];
  isKiwixDown = true;
  await startDownload("flaky");
  await until(() => getDownloadByBookId("flaky")?.retryAt, "wait");
  assert.equal(status("flaky"), "queued");
  assert.match(getDownloadByBookId("flaky")!.error!, /503/);
  processQueue();
  assert.equal(status("flaky"), "queued", "not before it is time");

  // The second try fails as well, the third one is the last
  await resumeDownload(getDownloadByBookId("flaky")!.id);
  await until(() => getDownloadByBookId("flaky")?.retryAt, "wait");

  isKiwixDown = false;
  await resumeDownload(getDownloadByBookId("flaky")!.id);
  await until(() => status("flaky") === "completed", "next try");
  assert.equal(getDownloadByBookId("flaky")!.error, null);

  isKiwixDown = true;
  timing.retryMs = [0];
  await rm(file("flaky"));
  await startDownload("flaky");
  for (let i = 0; i < 100 && status("flaky") !== "failed"; i++) {
    processQueue(); // Otherwise done every minute
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(status("flaky"), "failed", "gives up in the end");
  assert.equal(getDownloadByBookId("flaky")!.retryAt, null);
  timing.retryMs = waits;
});

test("a queued download can be moved to the front", async () => {
  for (const id of ["slow4", "slow5", "last1", "last2"]) await startDownload(id);
  await until(() => partSize("slow4") > 0 && partSize("slow5") > 0, "both running");
  moveToFront(getDownloadByBookId("last2")!.id);
  await cancelDownload(getDownloadByBookId("slow4")!.id);
  await until(() => status("last2") === "completed", "the one in front");
  await until(() => status("last1") === "completed", "the other one");
  const done = getDownloads().filter((d) => /^last/.test(d.bookId!));
  assert.ok(done.every((d) => d.status === "completed"));
  assert.ok(
    startOrder.indexOf("last2_2026-01.zim") < startOrder.indexOf("last1_2026-01.zim")
  );
  await cancelDownload(getDownloadByBookId("slow5")!.id);
});

test("continues interrupted downloads, including ones from older versions", async () => {
  await writeFile(file("legacy"), CONTENT.subarray(0, 100_000));
  db.insert(downloads)
    .values({
      bookId: "legacy",
      status: "downloading",
      filePath: file("legacy"),
      totalBytes: CONTENT.length,
      pid: 12345,
    })
    .run();
  resumeInterruptedDownloads();
  await until(() => status("legacy") === "completed", "recovered download");
  assert.deepEqual(await readFile(file("legacy")), CONTENT);
  assert.ok(rangeRequests.includes("legacy_2026-01.zim:100000"));
  await until(
    () => db.select().from(localZims).all().some((z) => z.bookId === "legacy"),
    "library entry"
  );
});

test("replaces damaged data and never accepts it", async () => {
  const waits = timing.retryMs;
  timing.retryMs = [];
  await startDownload("damaged");
  await startDownload("hopeless");
  await until(() => status("damaged") === "completed", "repaired download");
  assert.deepEqual(await readFile(file("damaged")), CONTENT);
  await until(() => status("hopeless") === "failed", "rejected download");
  assert.match(getDownloadByBookId("hopeless")!.error!, /No server/);
  assert.equal(existsSync(file("hopeless")), false);
  timing.retryMs = waits;
});

test("updates automatically, replaces the old version and notifies", async () => {
  const messages: string[] = [];
  const ntfy = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    messages.push(`${req.headers.title}: ${body}`);
    res.end();
  });
  await new Promise<void>((resolve) => ntfy.listen(0, "127.0.0.1", resolve));
  const notifyUrl = `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}/topic`;
  saveSettings({ ...getAllSettings(), notifyUrl });

  const old = ["auto_2025-06.zim", "auto_2025-11.zim"].map((n) => join(zimFolder, n));
  const unrelated = join(zimFolder, "auto_mini_2025-06.zim");
  for (const path of [...old, unrelated]) await writeFile(path, CONTENT);
  await scanLibrary();

  await startAutoUpdates();
  assert.equal(status("auto"), undefined, "off unless enabled");

  setAutoUpdateMode("auto", "replace");
  await startAutoUpdates();
  assert.ok(old.every((path) => existsSync(path)), "kept until the update is complete");
  await until(() => !old.some((path) => existsSync(path)), "old versions removed");
  assert.deepEqual(await readFile(file("auto")), CONTENT);
  assert.ok(existsSync(unrelated));
  await until(() => messages.length > 0, "notification");
  assert.deepEqual(messages, ["Download finished: auto (293 KB)"]);

  // The user's decision to cancel or pause is respected
  await rm(file("auto"));
  await writeFile(old[0], CONTENT);
  await scanLibrary();
  db.update(downloads).set({ status: "failed", error: CANCELLED }).where(eq(downloads.bookId, "auto")).run();
  await startAutoUpdates();
  assert.equal(status("auto"), "failed");

  saveSettings({ ...getAllSettings(), notifyUrl: "" });
  ntfy.close();
});

test("downloads wait outside the download hours", async () => {
  const at = (time: string) => new Date(`2026-01-01T${time}:00`);
  const setHours = (downloadFrom: string, downloadTo: string) =>
    saveSettings({ ...getAllSettings(), downloadFrom, downloadTo });

  setHours("23:00", "07:00");
  assert.deepEqual(
    ["22:59", "23:00", "03:00", "06:59", "07:00"].map((t) => isDownloadTime(at(t))),
    [false, true, true, true, false]
  );
  setHours("01:00", "05:30");
  assert.deepEqual(
    ["00:59", "01:00", "05:29", "05:30"].map((t) => isDownloadTime(at(t))),
    [false, true, true, false]
  );

  setHours("", "");
  await startDownload("slow2");
  await until(() => partSize("slow2") > 0, "first bytes");
  // A window that starts in two hours and is one hour long
  const hour = (offset: number) =>
    `${String((new Date().getHours() + offset) % 24).padStart(2, "0")}:00`;
  setHours(hour(2), hour(3));
  processQueue();
  assert.equal(status("slow2"), "queued");
  setHours("", "");
  processQueue();
  await until(() => status("slow2") === "completed", "continued download");
  assert.deepEqual(await readFile(file("slow2")), CONTENT);
});

test("only plain piece checksums are passed on", () => {
  const xml = (pieces: string) =>
    `<metalink><file name="x.zim"><size>5</size>${pieces}<url>https://m/x</url></file></metalink>`;
  const good = '<pieces length="4" type="sha-1">\n<hash>ab01</hash>\n<hash>cd23</hash>\n</pieces>';
  assert.ok(parseMeta4(xml(good)).metalink.includes(good));
  assert.equal(parseMeta4(xml(good)).size, 5);
  const bad = '<pieces length="4" type="sha-1"><hash>ab</hash><url>https://evil/x</url></pieces>';
  assert.doesNotMatch(parseMeta4(xml(bad)).metalink, /evil|pieces/);
});

test("meta4 file names can't point outside the download folder", () => {
  const xml = (name: string, url: string) =>
    `<metalink><file name="${name}"><url>${url}</url></file></metalink>`;
  assert.equal(parseMeta4(xml("../../etc/x.zim", "https://m/x")).fileName, "x.zim");
  assert.throws(() => parseMeta4(xml("x.sh", "https://m/x")));
  assert.throws(() => parseMeta4(xml("x.zim", "file:///etc/passwd")));
  assert.match(parseMeta4(xml("../a&amp;b.zim", "https://m/x")).metalink, /name="a&amp;b.zim.part"/);
});
