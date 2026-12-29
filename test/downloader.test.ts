import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { db, downloads, localZims } from "../src/db/index.js";
import { syncCatalogFromXml } from "../src/services/catalog.js";
import {
  cancelDownload,
  deleteDownload,
  getDownloadByBookId,
  parseMeta4,
  pauseDownload,
  rankMirrors,
  resumeDownload,
  resumeInterruptedDownloads,
  startDownload,
  stopAllDownloads,
} from "../src/services/downloader.js";
import { getLocalLibrary, scanLibrary } from "../src/services/library.js";

const CONTENT = Buffer.alloc(300_000, "zim");
const rangeRequests: string[] = [];

/** Serves <name>.zim.meta4 and the files. "slow" files trickle, "bad" mirrors 404. */
const server = createServer((req, res) => {
  const path = req.url!.slice(1);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  if (path.endsWith(".meta4")) {
    const name = path.replace(".meta4", "");
    const size = name.startsWith("wrongsize") ? CONTENT.length + 5 : CONTENT.length;
    if (name.startsWith("gone")) return res.writeHead(404).end();
    return res.end(
      `<metalink><file name="${name}"><size>${size}</size>` +
        `<url priority="2">${base}/${name}</url>` +
        `<url priority="1">${base}/bad/${name}</url></file></metalink>`
    );
  }
  if (path.startsWith("bad/")) return res.writeHead(404).end();

  const start = Number(req.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0);
  if (req.headers.range) rangeRequests.push(`${path}:${start}`);
  if (start >= CONTENT.length) return res.writeHead(416).end();
  res.writeHead(start ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Length": CONTENT.length - start,
    ...(start && {
      "Content-Range": `bytes ${start}-${CONTENT.length - 1}/${CONTENT.length}`,
    }),
  });

  if (!path.startsWith("slow") || start > 0) return res.end(CONTENT.subarray(start));
  let sent = 0;
  const timer = setInterval(() => {
    res.write(CONTENT.subarray(sent, (sent += 1000)));
  }, 20);
  res.on("close", () => clearInterval(timer));
});

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 300; i++) {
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mkdir(zimFolder, { recursive: true });
  syncCatalogFromXml(
    catalogXml(
      ["fast", "slow1", "slow2", "slow3", "gone", "wrongsize", "legacy", "huge"].map(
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

after(() => {
  stopAllDownloads();
  server.closeAllConnections();
  server.close();
});

test("falls back to the next mirror and adds the file to the library", async () => {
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
  await startDownload("fast");
  await until(() => partSize("slow2") > 0 && partSize("slow3") > 0, "both running");
  assert.equal(status("fast"), "queued");

  await cancelDownload(getDownloadByBookId("slow2")!.id);
  await until(() => status("fast") === "completed", "queued download");
  assert.equal(existsSync(`${file("slow2")}.part`), false);
  assert.equal(getDownloadByBookId("slow2")?.error, "Cancelled by user");

  await deleteDownload(getDownloadByBookId("slow3")!.id);
  assert.equal(getDownloadByBookId("slow3"), null);
  assert.equal(existsSync(`${file("slow3")}.part`), false);
});

test("reports why a download failed", async () => {
  await startDownload("gone");
  await startDownload("wrongsize");
  await until(() => status("gone") === "failed" && status("wrongsize") === "failed", "failures");
  assert.match(getDownloadByBookId("gone")!.error!, /no longer offers/);
  assert.match(getDownloadByBookId("wrongsize")!.error!, /wrong size/);
  await assert.rejects(startDownload("huge"), /Not enough disk space/);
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

test("prefers the fastest mirror and keeps broken ones as a last resort", async () => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const [bad, slow, fast] = ["bad/x.zim", "slowprobe.zim", "x.zim"].map((p) => `${base}/${p}`);
  assert.deepEqual(await rankMirrors([bad, slow, fast]), [fast, slow, bad]);
});

test("meta4 file names can't point outside the download folder", () => {
  const xml = (name: string, url: string) =>
    `<metalink><file name="${name}"><url>${url}</url></file></metalink>`;
  assert.equal(parseMeta4(xml("../../etc/x.zim", "https://m/x")).fileName, "x.zim");
  assert.throws(() => parseMeta4(xml("x.sh", "https://m/x")));
  assert.throws(() => parseMeta4(xml("x.zim", "file:///etc/passwd")));
});
