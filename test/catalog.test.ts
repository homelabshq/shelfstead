import { catalogXml, zimFolder } from "./setup.js";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { getBookById, getBookIcon, getCatalogStats, getVariants, searchBooks, syncCatalogFromXml } from "../src/services/catalog.js";
import { deleteLocalZim, getLibraryStatusMap, getLocalLibrary, scanLibrary } from "../src/services/library.js";
import { languageName, preferredLanguage } from "../src/services/languages.js";
import { parseZimName, variantLabel } from "../src/services/zim-name.js";

/** A file with just enough of a ZIM header to be recognized */
function fakeZim(): Buffer {
  const header = Buffer.alloc(80, 0xab);
  header.writeUInt32LE(72173914, 0);
  return header;
}

const ids = (filters: Parameters<typeof searchBooks>[0]) =>
  searchBooks(filters).groups.flatMap((g) => g.variants.map((book) => book.id));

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

test("search needs all words, whole languages, and ignores accents", () => {
  syncCatalogFromXml(
    catalogXml([
      { id: "a", file: "a_2026-01.zim", name: "a", title: "École de cuisine", language: "fra,eng", tags: "food;_category:ted" },
      { id: "b", file: "b_2026-01.zim", name: "b", title: "Illustrated cooking", language: "eng", tags: "seafood" },
    ])
  );
  assert.deepEqual(ids({ query: "cuisine ecole" }), ["a"]);
  assert.deepEqual(ids({ query: "food" }), ["a"]);
  assert.deepEqual(ids({ query: "ted" }), ["a"], "not inside illustrated");
  assert.deepEqual(ids({ query: "%" }).length, 2, "nothing to search for");
  assert.deepEqual(ids({ language: "eng" }), ["b", "a"], "mainly English first");
  assert.deepEqual(ids({ language: "en" }), []);
  assert.deepEqual(ids({ topic: "ted" }), ["a"]);
  assert.equal(searchBooks({ query: "cooking", language: "fra" }).otherLanguages, 1);
  assert.equal(getBookIcon("a")?.toString(), "icon");
});

test("the best match comes first", () => {
  const book = (id: string, title: string, articles: number, description = "") => ({
    id, file: `${id}_2026-01.zim`, name: id, title, articles, description,
  });
  syncCatalogFromXml(
    catalogXml([
      book("best", "Best of Wikipedia", 1_000_000),
      book("wikipedia", "Wikipedia", 20_000_000),
      book("osm", "OpenStreetMap Wiki", 500_000),
      book("stack", "Stack Overflow", 30_000_000, "Not about wikipedia"),
      book("so_ru", "Stack Overflow in Russian", 600_000),
      { ...book("ifixit", "iFixit", 50_000), tags: "_category:iFixit" },
    ])
  );
  assert.equal(ids({ query: "wikipedia" })[0], "wikipedia");
  assert.equal(ids({ query: "wikipedia" }).at(-1), "stack");
  assert.equal(ids({ query: "wiki" })[0], "wikipedia");
  assert.deepEqual(ids({ query: "stackoverflow" }), ["stack", "so_ru"]);
  assert.deepEqual(ids({ query: "how to repair a phone" }), ["ifixit"]);
  assert.equal(ids({ query: "wikipedia", sort: "title" })[0], "best");

  const typo = searchBooks({ query: "wikipdia" });
  assert.equal(typo.correctedQuery, "wikipedia");
  assert.equal(typo.groups[0].title, "Wikipedia");

  const partial = searchBooks({ query: "wikipedia zzzzzz" });
  assert.equal(partial.isPartial, true);
  assert.equal(partial.groups[0].title, "Wikipedia");
  assert.equal(searchBooks({ query: "zzzzzz" }).groups.length, 0);
});

test("the language of the browser is found in the catalog", () => {
  const available = ["deu", "eng", "fra"];
  assert.equal(preferredLanguage("de-AT,de;q=0.9,en;q=0.8", available), "deu");
  assert.equal(preferredLanguage("ja,en;q=0.5", available), "eng");
  assert.equal(preferredLanguage("*", available), "");
  assert.equal(preferredLanguage(undefined, available), "");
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
  assert.deepEqual(ids({}).sort(), ["maxi-2", "mini-1"], "old release is hidden");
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
    searchBooks({}).groups.map((g) => g.variants.map((b) => b.id)).sort(),
    [["french"], ["maxi", "mini"]]
  );
  assert.deepEqual(getVariants(getBookById("mini")!).map((b) => b.id), ["maxi", "mini"]);
  assert.equal(variantLabel("w_nopic_2026-01.zim"), "Without pictures");
  assert.equal(variantLabel("w_all_2026-01.zim"), null);
  assert.equal(languageName("fra"), "French");
  assert.equal(languageName("pih"), "pih");
});

test("syncing again picks up changed entries and records the time", () => {
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim", title: "Old" }]));
  syncCatalogFromXml(catalogXml([{ id: "a", file: "a_2026-01.zim", title: "New" }]));
  assert.equal(searchBooks({}).groups[0].title, "New");
  assert.ok(Date.now() - getCatalogStats().lastSync!.getTime() < 5000);
});
