import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { syncCatalogFromXml } from "../src/services/catalog.js";
import {
  getDownloadByBookId,
  mirrorCheck,
  startDownload,
  stopAllDownloads,
} from "../src/services/downloader.js";
import { measureMirrors, pickFastest, shouldSwitch } from "../src/services/mirrors.js";

const MB = 1024 * 1024;
const CONTENT = Buffer.alloc(40 * MB, "zim");
CONTENT.writeUInt32LE(72173914, 0);
const SHA1 = createHash("sha1").update(CONTENT).digest("hex");

/** Bytes per second of each mirror, 0 for as fast as possible */
const speeds: Record<string, number> = {};
/** Bytes each mirror sent of a file, by "<mirror>/<file>" */
const sent: Record<string, number> = {};

/**
 * Serves /<mirror>/<file>. The mirrors have different host names because aria2
 * limits the connections per host.
 */
const HOSTS: Record<string, string> = { a: "127.0.0.1", b: "localhost" };
const server = createServer((req, res) => {
  const path = req.url!.slice(1);
  if (path.endsWith(".meta4")) {
    const name = path.replace(".meta4", "");
    const urls = Object.entries(HOSTS).map(
      ([mirror, host], i) => `<url priority="${i + 1}">${address(mirror, name, host)}</url>`
    );
    return res.end(
      `<metalink><file name="${name}"><size>${CONTENT.length}</size>` +
        `<hash type="sha-1">${SHA1}</hash>${urls.join("")}</file></metalink>`
    );
  }
  const mirror = path.split("/")[0];
  if (mirror === "missing") return res.writeHead(404).end();
  if (mirror === "silent") return;
  // Like a mirror that turns out to be broken once the download runs
  const isDownload = req.headers["user-agent"]?.startsWith("aria2");
  if (path.includes("breaks") && mirror === "b" && isDownload) return res.writeHead(404).end();

  const [, from, to] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  let start = Number(from ?? 0);
  const end = to ? Number(to) + 1 : CONTENT.length;
  res.writeHead(req.headers.range ? 206 : 200, {
    "Accept-Ranges": "bytes",
    "Content-Length": end - start,
    "Content-Range": `bytes ${start}-${end - 1}/${mirror === "outdated" ? 5 : CONTENT.length}`,
  });
  const timer = setInterval(() => {
    if (res.writableNeedDrain) return;
    const size = speeds[mirror] ? speeds[mirror] / 50 : MB;
    const chunk = CONTENT.subarray(start, Math.min(start + size, end));
    res.write(chunk);
    start += chunk.length;
    sent[path] = (sent[path] ?? 0) + chunk.length;
    if (start >= end) {
      clearInterval(timer);
      res.end();
    }
  }, 20);
  res.on("close", () => clearInterval(timer));
});
const address = (mirror: string, name = "x.zim", host = "127.0.0.1") =>
  `http://${host}:${(server.address() as AddressInfo).port}/${mirror}/${name}`;

async function finished(id: string) {
  for (let i = 0; i < 1500; i++) {
    const download = getDownloadByBookId(id);
    if (download?.status === "completed") {
      return assert.ok(CONTENT.equals(await readFile(join(zimFolder, `${id}_2026-01.zim`))));
    }
    if (download?.status === "failed") assert.fail(download.error!);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for ${id}`);
}

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  await mkdir(zimFolder, { recursive: true });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  syncCatalogFromXml(
    catalogXml(
      ["picks", "breaks", "switches"].map((id) => ({
        id,
        file: `${id}_2026-01.zim`,
        baseUrl,
        sizeKb: CONTENT.length / 1024,
      }))
    )
  );
});
after(async () => {
  await stopAllDownloads();
  server.closeAllConnections();
  server.close();
});

test("measures mirrors and leaves out ones that don't have the file", async () => {
  Object.assign(speeds, { fast: 0, slow: 100_000 });
  const mirrors = ["slow", "missing", "silent", "outdated", "fast"].map((m) => address(m));
  const start = performance.now();
  const result = await measureMirrors(mirrors, CONTENT.length, new AbortController().signal);
  assert.ok(performance.now() - start < 7000, "a silent mirror doesn't hold it up");

  const [slow, ...others] = mirrors.map((url) => result.get(url)!);
  assert.ok(slow > 50_000 && slow < 150_000, `about 100 KB/s, not ${slow}`);
  assert.deepEqual(others.slice(0, 3), [0, 0, 0]);
  assert.deepEqual(pickFastest(result), [address("fast")]);
});

test("picks the fastest mirrors", () => {
  const pick = (...list: number[]) =>
    pickFastest(new Map(list.map((speed, i) => [String(i), speed])));
  assert.deepEqual(pick(32, 1337, 573, 4904), ["3", "1"]);
  assert.deepEqual(pick(5, 6, 7, 8, 9), ["4", "3", "2", "1"]);
  assert.deepEqual(pick(0, 0), []);
});

test("only switches if there is a clear difference", () => {
  const check = (a: number, b: number, other: number) =>
    shouldSwitch(["a", "b"], new Map([["a", a], ["b", b], ["other", other]]));
  assert.equal(check(100, 80, 150), false);
  assert.equal(check(100, 80, 250), true, "another one is much faster");
  assert.equal(check(100, 1, 0), true, "a used one hardly sends anything");
  assert.equal(check(0, 0, 0), false, "nothing works, so nothing is better");
});

test("downloads from the fast mirror only", async () => {
  Object.assign(speeds, { a: 100_000, b: 0 });
  await startDownload("picks");
  await finished("picks");
  assert.ok(sent["a/picks_2026-01.zim"] < MB, "only the test of its speed");
});

test("uses the slower mirror if the fast one breaks", async () => {
  Object.assign(speeds, { a: 1 * MB, b: 0 });
  // Fast enough by the time it is needed
  setTimeout(() => (speeds.a = 0), 7000);
  await startDownload("breaks");
  await finished("breaks");
  assert.ok(sent["b/breaks_2026-01.zim"] > 0, "was the fastest when tested");
  assert.ok(sent["a/breaks_2026-01.zim"] >= CONTENT.length);
});

test("switches to another mirror when the used one becomes slow", async () => {
  mirrorCheck.intervalMs = 1000;
  Object.assign(speeds, { a: 4 * MB, b: 100_000 });
  await startDownload("switches");
  // The first test is over as soon as b's is out of time
  await new Promise((resolve) => setTimeout(resolve, 6500));
  Object.assign(speeds, { a: 50_000, b: 0 });
  await finished("switches");
  assert.ok(sent["b/switches_2026-01.zim"] > 20 * MB);
  assert.ok(sent["a/switches_2026-01.zim"] < 20 * MB);
});
