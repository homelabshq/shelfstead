import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import cron from "node-cron";
import { db, downloads } from "../src/db/index.js";
import { syncCatalogFromXml } from "../src/services/catalog.js";
import { scanLibrary } from "../src/services/library.js";
import { getAllSettings } from "../src/services/settings.js";
import browse from "../src/routes/browse.js";
import downloadsPage from "../src/routes/downloads.js";
import settings from "../src/routes/settings.js";

const get = async (app: typeof browse, path = "/") => {
  const response = await app.request(path, { headers: { host: "home.local:3000" } });
  assert.equal(response.status, 200);
  return response.text();
};

// Saving the settings starts the schedule, which would keep the test running
after(() => cron.getTasks().forEach((task) => void task.stop()));
before(async () => {
  await mkdir(zimFolder, { recursive: true });
  syncCatalogFromXml(
    catalogXml([
      { id: "big", title: "Big one", name: "big", file: "big_2026-01.zim", sizeKb: 1e13 },
      { id: "small", title: "Small one", name: "small", file: "small_2026-01.zim" },
      { id: "full", title: "Atlas", name: "atlas", file: "atlas_maxi_2026-01.zim", sizeKb: 1e13 },
      { id: "mini", title: "Atlas", name: "atlas", file: "atlas_mini_2026-01.zim", sizeKb: 5 },
      { id: "wait", title: "Waiting", name: "wait", file: "wait_2026-01.zim" },
      { id: "next", title: "Next", name: "next", file: "next_2026-01.zim" },
      { id: "retry", title: "Retry", name: "retry", file: "retry_2026-01.zim" },
    ])
  );
});

test("explains the first steps, and what is too big for the disk", async () => {
  const page = await get(browse, "/?lang=");
  assert.match(page, /first-steps/);
  assert.equal(page.match(/Too big: you have/g)?.length, 1, "only the big one");
  assert.match(page, /value="mini" selected/, "suggests the version that fits");
  assert.match(page, /\(too big\)/);
});

test("the downloads page offers what is possible", async () => {
  const at = (minute: number) => new Date(2026, 0, 1, 0, minute);
  const small = join(zimFolder, "small_2026-01.zim");
  await writeFile(small, "x");
  db.insert(downloads)
    .values([
      { bookId: "small", status: "completed", filePath: small, startedAt: at(0) },
      { bookId: "next", status: "queued", startedAt: at(1) },
      { bookId: "wait", status: "queued", startedAt: at(2) },
      {
        bookId: "retry",
        status: "queued",
        startedAt: at(0),
        error: "Kiwix can't be reached",
        retryAt: new Date(Date.now() + 270_000),
      },
    ])
    .run();
  await scanLibrary();

  const page = await get(downloadsPage);
  assert.match(page, /href="http:\/\/home\.local:8080\/viewer#small_2026-01"/);
  assert.match(page, /Download Waiting next/);
  assert.doesNotMatch(page, /Download Next next/, "is already");
  assert.match(page, /trying again in 5 min/);
  assert.match(page, /Try Retry again now/);
  assert.match(page, /problem with the connection/);
  assert.ok(page.indexOf(">Next<") < page.indexOf(">Waiting<"));
  assert.ok(page.indexOf(">Waiting<") < page.indexOf(">Retry<"));
  assert.doesNotMatch(await get(browse, "/?lang="), /first-steps/);
});

test("settings can be saved without a speed limit", async () => {
  assert.match(await get(settings), /name="speedLimit"[^>]*value=""/);
  const save = (speedLimit: string) =>
    settings.request("/", {
      method: "POST",
      body: new URLSearchParams({ ...getAllSettings(), speedLimit, schedule: "0 0 * * *" }),
    });
  assert.equal((await save("1.5")).status, 302);
  assert.equal(getAllSettings().speedLimit, "1.5");
  assert.equal((await save("")).status, 302);
  assert.equal(getAllSettings().speedLimit, "0");
  const response = await save("fast");
  assert.equal(response.status, 400);
  assert.match(await response.text(), /<details class="section advanced" open/);
});
