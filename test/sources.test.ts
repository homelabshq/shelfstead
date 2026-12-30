import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { getArchiveFiles, parseArchiveUrl, searchArchive } from "../src/services/archive.js";
import { searchBooks, syncCatalogFromXml } from "../src/services/catalog.js";
import { deleteDownload, getDownloads, pauseDownload, resumeDownload, resumeInterruptedDownloads, stopAllDownloads } from "../src/services/downloader.js";
import { getLocalLibrary, removeOldReleases, scanLibrary } from "../src/services/library.js";
import { safeFileName } from "../src/services/link-info.js";
import { addLink, parseLink } from "../src/services/links.js";
import { checkWebsites, getWebsites, removeWebsite, requestWebsite } from "../src/services/zimit.js";

/** A ZIM file as far as header and checksum go */
function zim(size: number): Buffer {
  const data = Buffer.alloc(size, "content");
  data.writeUInt32LE(72173914, 0);
  data.writeBigUInt64LE(BigInt(size - 16), 72);
  createHash("md5").update(data.subarray(0, size - 16)).digest().copy(data, size - 16);
  return data;
}
const CONTENT = zim(200_000);
const DAMAGED = Buffer.from(CONTENT);
DAMAGED[100_000] ^= 1;
let isRepaired = false;
// Too large for one answer, so a download can be paused
const LARGE = zim(30_000_000);
let isSlow = false;
let latestName = "first.zim";

const server = createServer((req, res) => {
  const { pathname } = new URL(req.url!, "http://x");
  if (pathname === "/moved.zim") {
    return res.writeHead(302, { Location: "/files/target_2026-01.zim" }).end();
  }
  if (pathname === "/page.zim") return res.end("<html>Not a file</html>");
  if (pathname === "/gone.zim") return res.writeHead(404).end();
  const content = pathname.includes("large") || pathname === "/latest"
    ? LARGE
    : pathname.includes("damaged") && !isRepaired ? DAMAGED : CONTENT;
  const [, start, end] = req.headers.range?.match(/bytes=(\d+)-(\d*)/) ?? [];
  const from = Number(start ?? 0);
  const to = end ? Number(end) + 1 : content.length;
  res.writeHead(start ? 206 : 200, {
    "Content-Length": to - from,
    ...(start && { "Content-Range": `bytes ${from}-${to - 1}/${content.length}` }),
    ...(pathname === "/latest" && {
      "Content-Disposition": `attachment; filename=${latestName}`,
    }),
    ...(pathname === "/get" && {
      "Content-Disposition": "attachment; filename=x.zim; filename*=UTF-8''..%2F..%2F%C3%A9t%C3%A9%201%2B1.zim",
    }),
  });
  if (!isSlow || to - from < 1000) return res.end(content.subarray(from, to));
  res.write(content.subarray(from, from + 100_000)); // Then nothing more
});
let base = "";

// Answers for the services on the internet, by the start of the address
const answers = new Map<string, (url: URL, body: any) => [number, unknown]>();
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (/^(127\.0\.0\.1|localhost)$/.test(url.hostname)) return realFetch(input, init);
  for (const [prefix, answer] of answers) {
    if (!url.href.startsWith(prefix)) continue;
    const [status, body] = answer(url, init?.body && JSON.parse(String(init.body)));
    return Response.json(body, { status });
  }
  throw new Error(`Unexpected request to ${url}`);
};

async function until(condition: () => unknown, what: string) {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting: ${what}`);
}
const find = (title: string) => getDownloads().find((d) => d.title === title);
const hasStatus = (title: string, status: string) => () => find(title)?.status === status;

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mkdir(zimFolder, { recursive: true });
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim" }]));
});
beforeEach(() => answers.clear());
after(async () => {
  await stopAllDownloads();
  server.closeAllConnections();
  server.close();
});

test("a link is downloaded, verified and named in the library", async () => {
  await addLink(`${base}/files/my_wiki_2025-05.zim?token=1#top`);
  await until(hasStatus("my wiki", "completed"), "download");
  await until(() => getLocalLibrary().length === 1, "library");

  const file = join(zimFolder, "my_wiki_2025-05.zim");
  assert.deepEqual(await readFile(file), CONTENT);
  const [entry] = getLocalLibrary();
  assert.equal(entry.catalogInfo?.title, "my wiki");
  assert.equal(entry.catalogInfo?.publisher, "127.0.0.1");
  assert.equal(entry.hasUpdate, false);
  assert.deepEqual(searchBooks({}).groups.map((g) => g.title), ["a"], "not searchable");

  // Survives a sync, which removes unknown entries from the catalog
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim" }]));
  await scanLibrary();
  assert.equal(getLocalLibrary()[0].catalogInfo?.title, "my wiki");
  await assert.rejects(addLink(`${base}/other/my_wiki_2025-05.zim`), /already a file/);
});

test("names come from the server or the link, and stay inside the folder", async () => {
  await addLink(`${base}/get`, { title: "A title" });
  await addLink(`${base}/moved.zim`);
  await until(hasStatus("A title", "completed"), "attachment");
  await until(hasStatus("moved", "completed"), "redirect");
  assert.ok(existsSync(join(zimFolder, "ete_1_1.zim")));
  assert.equal(safeFileName("..\\..\\.hidden.ZIM"), "hidden.zim");
  assert.equal(safeFileName("/..zim"), "");
  assert.equal(safeFileName("维基 百科.zim"), "维基_百科.zim");
  assert.ok(Buffer.byteLength(safeFileName(`${"维".repeat(300)}.zim`)) < 210);
});

test("links that lead to no ZIM file are refused", async () => {
  await assert.rejects(addLink(`${base}/page.zim`), /doesn't lead to a ZIM file/);
  await assert.rejects(addLink(`${base}/gone.zim`), /404/);
  await assert.rejects(addLink(`${base}/`), /no file name/);
  await assert.rejects(addLink("file:///etc/passwd"), /http/);
  await assert.rejects(addLink("hello"), /http/);
  assert.equal(
    parseLink("https://download.kiwix.org/zim/other/x_2026-01.zim").pathname,
    "/zim/other/x_2026-01.zim.meta4"
  );
  assert.equal(
    parseLink("https://mirror.download.kiwix.org/zim/x_2026-01.zim").href,
    "https://download.kiwix.org/zim/x_2026-01.zim.meta4"
  );
});

test("a damaged file is not accepted, and trying again starts over", async () => {
  await addLink(`${base}/damaged.zim`);
  await until(hasStatus("damaged", "failed"), "failure");
  assert.match(find("damaged")!.error!, /damaged/);
  assert.ok(!existsSync(join(zimFolder, "damaged.zim")));
  assert.ok(!existsSync(join(zimFolder, "damaged.zim.part")));

  // A smaller file someone puts there meanwhile isn't mistaken for a partial one
  await writeFile(join(zimFolder, "damaged.zim"), "mine");
  resumeInterruptedDownloads();
  assert.equal(await readFile(join(zimFolder, "damaged.zim"), "utf8"), "mine");
  await rm(join(zimFolder, "damaged.zim"));

  isRepaired = true;
  await resumeDownload(find("damaged")!.id);
  await until(hasStatus("damaged", "completed"), "second try");
});

test("continues a complete file that only had to be checked", async () => {
  const file = join(zimFolder, "large.zim");
  isSlow = true;
  await addLink(`${base}/large.zim`);
  await until(() => existsSync(`${file}.part.aria2`), "start");
  pauseDownload(find("large")!.id);
  await until(() => find("large")!.status === "paused", "pause");
  await new Promise((resolve) => setTimeout(resolve, 1500));

  // As aria2 leaves it when the transfer is complete
  await writeFile(`${file}.part`, LARGE);
  await rm(`${file}.part.aria2`);
  await resumeDownload(find("large")!.id);
  await until(hasStatus("large", "completed"), "check without a transfer");
  assert.ok(!existsSync(`${file}.part`));
  isSlow = false;

  // Incomplete and without a control file: starts over
  await rm(file);
  await writeFile(`${file}.part`, LARGE.subarray(0, 1000));
  await addLink(`${base}/large.zim`);
  await until(hasStatus("large", "completed"), "started over");
  assert.deepEqual(await readFile(file), LARGE);
});

test("never replaces a file that appears during the download", async () => {
  const file = join(zimFolder, "large2.zim");
  isSlow = true;
  await addLink(`${base}/large2.zim`);
  await until(() => existsSync(`${file}.part.aria2`), "start");
  pauseDownload(find("large2")!.id);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await writeFile(`${file}.part`, LARGE);
  await rm(`${file}.part.aria2`);
  await resumeDownload(find("large2")!.id);
  await until(() => find("large2")!.isChecking, "check");
  await writeFile(file, "mine");
  await until(() => find("large2")!.status !== "downloading", "end");
  assert.match(find("large2")!.error ?? "", /already a file/);
  assert.equal(await readFile(file, "utf8"), "mine");
  isSlow = false;
});

test("leaves nothing behind when a link leads to another file", async () => {
  isSlow = true;
  await addLink(`${base}/latest`, { title: "Latest" });
  await until(() => existsSync(join(zimFolder, "first.zim.part.aria2")), "start");
  pauseDownload(find("Latest")!.id);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  latestName = "second.zim";
  isSlow = false;
  await resumeDownload(find("Latest")!.id);
  await until(hasStatus("Latest", "completed"), "other file");
  assert.ok(existsSync(join(zimFolder, "second.zim")));
  assert.ok(!existsSync(join(zimFolder, "first.zim.part")));
  assert.ok(!existsSync(join(zimFolder, "first.zim.part.aria2")));
});

test("automatic updates leave files from links alone", async () => {
  await addLink(`${base}/a_2020-05.zim`, { title: "Old one" });
  await until(hasStatus("Old one", "completed"), "old release");
  await writeFile(join(zimFolder, "a_2019-01.zim"), CONTENT);
  await writeFile(join(zimFolder, "a_2026-01.zim"), CONTENT);
  await scanLibrary();
  // Also once it is no longer in the list of downloads
  await deleteDownload(find("Old one")!.id);
  await scanLibrary();
  await removeOldReleases("a_2026-01.zim");
  assert.ok(existsSync(join(zimFolder, "a_2020-05.zim")));
  assert.ok(!existsSync(join(zimFolder, "a_2019-01.zim")));
  const old = getLocalLibrary().find((z) => z.fileName === "a_2020-05.zim")!;
  assert.deepEqual([old.catalogInfo?.title, old.hasUpdate], ["Old one", false]);
});

test("finds ZIM files in the Internet Archive", async () => {
  let query = "";
  answers.set("https://archive.org/advancedsearch.php", (url) => {
    query = url.searchParams.get("q")!;
    const doc = { identifier: "maps", title: ["Maps", "x"], description: "<b>Big</b> &amp; good", downloads: 5 };
    return [200, { response: { numFound: 1, docs: [doc] } }];
  });
  answers.set("https://archive.org/metadata/maps", () => [
    200,
    {
      metadata: { title: "Maps" },
      dir: "/3/items/maps",
      workable_servers: ["ia1.us.archive.org", "evil.example"],
      alternate_locations: { workable: [{ server: "dn1.ca.archive.org", dir: "/0/items/maps" }] },
      files: [
        { name: "sub dir/map #1.zim", size: "10", sha1: "a".repeat(40) },
        { name: "secret.zim", size: "10", private: "true" },
        { name: "map.zim.torrent", size: "1" },
      ],
    },
  ]);
  const { items } = await searchArchive('europe) OR "x');
  assert.match(query, /AND "europe" AND "OR" AND "x"$/);
  assert.match(query, /NOT title:\(wikipedia OR/);
  await searchArchive("Wikipedia 2020");
  assert.match(query, /NOT title:\(wiktionary OR/, "unless searched for");
  assert.equal(items[0].title, "Maps");
  assert.equal(items[0].description, "Big & good");

  answers.set("https://archive.org/advancedsearch.php", () => [
    200,
    { response: { numFound: 1, docs: [{ identifier: "x", description: "<".repeat(200_000) }] } },
  ]);
  const start = performance.now();
  await searchArchive("x");
  assert.ok(performance.now() - start < 1000, "odd descriptions take no time");

  const { files } = await getArchiveFiles("maps");
  assert.deepEqual(files.map((f) => f.url), [
    "https://archive.org/download/maps/sub%20dir/map%20%231.zim",
  ]);
  assert.deepEqual(files[0].mirrors, [
    "https://ia1.us.archive.org/3/items/maps/sub%20dir/map%20%231.zim",
    "https://dn1.ca.archive.org/0/items/maps/sub%20dir/map%20%231.zim",
  ]);
  assert.deepEqual(parseArchiveUrl(new URL(files[0].url)), { id: "maps", file: "sub dir/map #1.zim" });
  assert.deepEqual(parseArchiveUrl(new URL("https://archive.org/details/maps")), { id: "maps", file: null });
});

test("a website is requested, followed and downloaded when it is ready", async () => {
  const API = "https://zimit.kiwix.org/api/v1/requests";
  const clientIds: unknown[] = [];
  let task: Record<string, unknown> = { status: "requested", progress: 0 };
  answers.set(`${API}/t`, () => [200, task]);
  answers.set(API, (_url, body) => {
    clientIds.push(body.uniqueId);
    if (body.url.includes("wikipedia")) {
      return [400, { detail: { error: "blacklisted", blacklist: { reason: "already_zimed" } } }];
    }
    // Zimit forgets the names it gave out when it restarts
    if (body.uniqueId === "old") return [429, { detail: { reason: "invalid_unique_id" } }];
    return [201, { id: `t${clientIds.length}`, newUniqueId: body.uniqueId ? null : "old" }];
  });

  await assert.rejects(requestWebsite("not a website"), /address/);
  await assert.rejects(requestWebsite("wikipedia.org"), /already offers/);
  await requestWebsite("www.example.com/docs");
  assert.equal(getWebsites()[0].url, "https://www.example.com/docs");

  task = { status: "scraper_running", progress: 40 };
  await checkWebsites();
  assert.deepEqual([getWebsites()[0].isRunning, getWebsites()[0].progress], [true, 40]);

  task = { status: "succeeded", downloadLink: `${base}/example.com_ab12.zim`, partialZim: false };
  await checkWebsites();
  assert.equal(getWebsites().length, 0);
  await until(hasStatus("example.com/docs", "completed"), "website");

  await requestWebsite("https://example.org");
  assert.deepEqual(clientIds, [null, null, "old", null]);
  task = { status: "failed", downloadLink: null };
  await checkWebsites();
  assert.match(getWebsites()[0].error!, /could not/);
  await removeWebsite(getWebsites()[0].taskId);
  assert.equal(getWebsites().length, 0);

  // Cancelled while Zimit is being asked
  await requestWebsite("https://example.net");
  const { taskId } = getWebsites()[0];
  task = { status: "succeeded", downloadLink: `${base}/example.net.zim`, partialZim: false };
  await Promise.all([checkWebsites(), removeWebsite(taskId)]);
  assert.equal(find("example.net"), undefined);

  // Zimit has forgotten it
  await requestWebsite("https://example.net");
  answers.set(`${API}/t`, () => [400, { detail: "Failed to find task on Zimfarm with HTTP 404" }]);
  await checkWebsites();
  assert.equal(getWebsites()[0].error, null, "may be temporary");
  for (let i = 0; i < 30; i++) await checkWebsites();
  assert.match(getWebsites()[0].error!, /doesn't know/);
});
