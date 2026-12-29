import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { getBookIcon, getCatalogStats, groupVariants, searchBooks, syncCatalogFromXml, getAvailableTags } from "../src/services/catalog.js";
import { deleteLocalZim, getLibraryStatusMap, getLocalLibrary, scanLibrary } from "../src/services/library.js";
import { languageName } from "../src/services/languages.js";
import { parseZimName, variantLabel } from "../src/services/zim-name.js";

/** A file with just enough of a ZIM header to be recognized */
function fakeZim(): Buffer {
  const header = Buffer.alloc(80, 0xab);
  header.writeUInt32LE(72173914, 0);
  return header;
}

const ids = (filters: Parameters<typeof searchBooks>[0]) =>
  searchBooks(filters).map((book) => book.id);

beforeEach(async () => {
  await rm(zimFolder, { recursive: true, force: true });
  await mkdir(zimFolder, { recursive: true });
  await scanLibrary();
});

test("parses series and release from names and URLs", () => {
  assert.deepEqual(
    parseZimName("https://x/zim/wikipedia_en_all_maxi_2026-08.zim.meta4"),
    { series: "wikipedia_en_all_maxi", release: "2026-08" }
  );
  assert.deepEqual(parseZimName("gutenberg_it_all_2026-11a.zim"), {
    series: "gutenberg_it_all",
    release: "2026-11a",
  });
  assert.deepEqual(parseZimName("my notes.zim"), {
    series: "my notes",
    release: null,
  });
});

test("search matches whole languages and tags, all words, and ignores accents", () => {
  syncCatalogFromXml(
    catalogXml([
      { id: "a", file: "a_2026-01.zim", title: "École de cuisine", language: "fra,eng", tags: "food;_category:other" },
      { id: "b", file: "b_2026-01.zim", title: "100% cooking", language: "eng", tags: "seafood" },
    ])
  );
  assert.deepEqual(ids({ query: "cuisine ecole" }), ["a"]);
  assert.deepEqual(ids({ query: "%" }), ["b"]);
  assert.deepEqual(ids({ language: "eng" }), ["b", "a"]);
  assert.deepEqual(ids({ language: "en" }), []);
  assert.deepEqual(ids({ tags: ["food"] }), ["a"]);
  assert.deepEqual(ids({ category: "other" }), ["a"]);
  assert.deepEqual(getAvailableTags({ language: "fra" }), ["food"]);
  assert.equal(getBookIcon("a")?.toString(), "icon");
});

test("a new release has a new id and is offered as an update", async () => {
  await writeFile(join(zimFolder, "wiki_maxi_2026-01.zim"), fakeZim());
  await writeFile(join(zimFolder, "wiki_mini_2026-05.zim"), fakeZim());
  syncCatalogFromXml(
    catalogXml([
      { id: "maxi-1", file: "wiki_maxi_2026-01.zim" },
      { id: "mini-1", file: "wiki_mini_2026-05.zim" },
    ])
  );
  await scanLibrary();
  assert.deepEqual(getLocalLibrary().map((z) => [z.bookId, z.hasUpdate]), [
    ["maxi-1", false],
    ["mini-1", false],
  ]);

  syncCatalogFromXml(
    catalogXml([
      { id: "maxi-2", file: "wiki_maxi_2026-01a.zim" },
      { id: "mini-1", file: "wiki_mini_2026-05.zim" },
    ])
  );
  assert.deepEqual(ids({}), ["maxi-2", "mini-1"], "old release is hidden");
  await scanLibrary();
  assert.equal(getLibraryStatusMap().get("maxi-2")?.hasUpdate, true);
  assert.equal(getLibraryStatusMap().get("mini-1")?.hasUpdate, false);

  // Once the new release is there, the old file is outdated rather than updatable
  await writeFile(join(zimFolder, "wiki_maxi_2026-01a.zim"), fakeZim());
  await scanLibrary();
  assert.deepEqual(
    getLocalLibrary().map((z) => [z.fileName, z.hasUpdate, z.isOldRelease]),
    [
      ["wiki_maxi_2026-01.zim", false, true],
      ["wiki_maxi_2026-01a.zim", false, false],
      ["wiki_mini_2026-05.zim", false, false],
    ]
  );
});

test("a broken catalog response keeps the existing catalog", () => {
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim" }]));
  assert.throws(() => syncCatalogFromXml('<library><book id="x"'), /incomplete/);
  assert.throws(() => syncCatalogFromXml("<library></library>"), /no books/);
  assert.deepEqual(ids({}), ["a"]);
});

test("partial files are ignored and valid ones are listed for kiwix-serve", async () => {
  await writeFile(join(zimFolder, "a & b_2026-01.zim"), fakeZim());
  await writeFile(join(zimFolder, "partial_2026-01.zim.part"), "x");
  await writeFile(join(zimFolder, "garbage_2026-01.zim"), "x");
  await scanLibrary();

  assert.equal(getLocalLibrary().length, 2);
  const xml = await readFile(join(zimFolder, "kiwix-library.opds"), "utf-8");
  assert.equal(xml.match(/<entry>/g)?.length, 1);
  assert.match(xml, /href="a &amp; b_2026-01.zim"/);
  assert.match(xml, /urn:uuid:abababab-abab-abab-abab-abababababab</);
});

test("a file that can't be deleted stays in the library", async () => {
  await writeFile(join(zimFolder, "a_2026-01.zim"), fakeZim());
  await scanLibrary();
  const [zim] = getLocalLibrary();

  // Deleting a directory with unlink fails even when running as root
  await rm(zim.filePath);
  await mkdir(zim.filePath);
  await assert.rejects(deleteLocalZim(zim));
  assert.equal(getLocalLibrary().length, 1);

  await rm(zim.filePath, { recursive: true });
  await deleteLocalZim(zim);
  assert.equal(getLocalLibrary().length, 0);
});

test("variants of a book are grouped, largest first", () => {
  syncCatalogFromXml(
    catalogXml([
      { id: "mini", file: "w_mini_2026-01.zim", title: "Wiki", sizeKb: 1 },
      { id: "maxi", file: "w_maxi_2026-01.zim", title: "Wiki", sizeKb: 9 },
      { id: "french", file: "f_maxi_2026-01.zim", title: "Wiki", language: "fra" },
    ])
  );
  assert.deepEqual(
    groupVariants(searchBooks({})).map((g) => g.variants.map((b) => b.id)).sort(),
    [["french"], ["maxi", "mini"]]
  );
  assert.equal(variantLabel("w_nopic_2026-01.zim"), "Without pictures");
  assert.equal(variantLabel("w_all_2026-01.zim"), null);
  assert.equal(languageName("fra"), "French");
  assert.equal(languageName("pih"), "pih");
});

test("syncing again picks up changed entries and records the time", () => {
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim", title: "Old" }]));
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim", title: "New" }]));
  assert.equal(searchBooks({})[0].title, "New");
  assert.ok(Date.now() - getCatalogStats().lastSync!.getTime() < 5000);
});
