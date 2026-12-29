import { XMLParser } from "fast-xml-parser";
import {
  db,
  catalogBooks,
  downloads,
  localZims,
  type NewCatalogBook,
} from "../db/index.js";
import { eq, getTableColumns, isNotNull, sql } from "drizzle-orm";
import { readFile } from "fs/promises";

const KIWIX_CATALOG_URL =
  "https://download.kiwix.org/library/library_zim.xml";

interface KiwixBook {
  "@_id": string;
  "@_name": string;
  "@_title": string;
  "@_description"?: string;
  "@_language"?: string;
  "@_creator"?: string;
  "@_publisher"?: string;
  "@_date"?: string;
  "@_size"?: string;
  "@_url"?: string;
  "@_favicon"?: string;
  "@_tags"?: string;
  "@_mediaCount"?: string;
  "@_articleCount"?: string;
}

interface KiwixLibrary {
  library?: { book?: KiwixBook[] } | string;
}

async function fetchCatalog(): Promise<string> {
  console.log("Fetching Kiwix catalog...");
  const response = await fetch(KIWIX_CATALOG_URL, {
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch catalog: ${response.status} ${response.statusText}`
    );
  }
  return response.text();
}

function parseTagsString(tagsString: string | undefined) {
  const userTags: string[] = [];
  const special = new Map<string, string>();

  for (const tag of splitList(tagsString, ";")) {
    if (tag.startsWith("_")) {
      const separator = tag.indexOf(":");
      if (separator > 0) {
        special.set(tag.slice(1, separator), tag.slice(separator + 1));
      }
    } else {
      userTags.push(tag);
    }
  }

  const flag = (name: string) =>
    special.has(name) ? special.get(name) === "yes" : null;

  return {
    tags: userTags.length > 0 ? userTags.join(";") : null,
    category: special.get("category") ?? null,
    hasFtIndex: flag("ftindex"),
    hasPictures: flag("pictures"),
    hasVideos: flag("videos"),
    hasDetails: flag("details"),
  };
}

function splitList(value: string | null | undefined, separator: string) {
  return (value ?? "")
    .split(separator)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseCatalog(xml: string): NewCatalogBook[] {
  // A cut-off response would otherwise parse fine and look like a smaller catalog
  if (!xml.trimEnd().endsWith("</library>")) {
    throw new Error("Catalog is incomplete or not a Kiwix library file");
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    isArray: (name) => name === "book",
  });

  const { library } = parser.parse(xml) as KiwixLibrary;
  const books = typeof library === "object" ? (library.book ?? []) : [];
  if (books.length === 0) {
    throw new Error("Catalog contains no books");
  }

  const syncedAt = new Date();
  const toInt = (value: string | undefined) =>
    value ? parseInt(value, 10) : null;

  return books.map((book) => ({
    id: book["@_id"],
    name: book["@_name"],
    title: book["@_title"],
    description: book["@_description"] ?? null,
    language: book["@_language"] ?? null,
    creator: book["@_creator"] ?? null,
    publisher: book["@_publisher"] ?? null,
    date: book["@_date"] ?? null,
    size: toInt(book["@_size"]),
    url: book["@_url"] ?? null,
    favicon: book["@_favicon"] ?? null,
    ...parseTagsString(book["@_tags"]),
    mediaCount: toInt(book["@_mediaCount"]),
    articleCount: toInt(book["@_articleCount"]),
    syncedAt,
  }));
}

/** Replace the stored catalog with the given library XML */
export function syncCatalogFromXml(xml: string): number {
  const books = parseCatalog(xml);
  console.log(`Syncing ${books.length} books to database...`);

  const { id: _id, ...updatable } = getTableColumns(catalogBooks);
  const overwrite = Object.fromEntries(
    Object.entries(updatable).map(([key, column]) => [
      key,
      sql.raw(`excluded.${column.name}`),
    ])
  );

  // One transaction: far fewer disk syncs, and a failure keeps the old catalog
  db.transaction((tx) => {
    const batchSize = 200;
    for (let i = 0; i < books.length; i += batchSize) {
      tx.insert(catalogBooks)
        .values(books.slice(i, i + batchSize))
        .onConflictDoUpdate({ target: catalogBooks.id, set: overwrite })
        .run();
    }

    // Drop releases Kiwix has replaced. Ones our own records point to are kept
    // for their title, but lose their sync time to mark them as outdated.
    const outdated = sql`id NOT IN (
      SELECT value FROM json_each(${JSON.stringify(books.map((book) => book.id))})
    )`;
    tx.run(sql`
      DELETE FROM ${catalogBooks}
      WHERE ${outdated}
        AND id NOT IN (SELECT book_id FROM ${downloads} WHERE book_id IS NOT NULL)
        AND id NOT IN (SELECT book_id FROM ${localZims} WHERE book_id IS NOT NULL)
    `);
    tx.update(catalogBooks).set({ syncedAt: null }).where(outdated).run();
  });

  cache = null;
  console.log("Catalog sync complete!");
  return books.length;
}

export async function syncCatalogFromFile(filePath: string): Promise<number> {
  return syncCatalogFromXml(await readFile(filePath, "utf-8"));
}

export async function syncCatalog(): Promise<number> {
  return syncCatalogFromXml(await fetchCatalog());
}

// Icons make up ~90% of the catalog, so they are only read when requested
const { favicon: _favicon, ...columnsWithoutIcon } =
  getTableColumns(catalogBooks);

export const bookColumns = {
  ...columnsWithoutIcon,
  hasIcon: sql<number>`${catalogBooks.favicon} IS NOT NULL`,
};

export function getBookById(id: string) {
  return db
    .select(bookColumns)
    .from(catalogBooks)
    .where(eq(catalogBooks.id, id))
    .get();
}

export type Book = NonNullable<ReturnType<typeof getBookById>>;

export function getBookIcon(id: string): Buffer | null {
  const row = db
    .select({ favicon: catalogBooks.favicon })
    .from(catalogBooks)
    .where(eq(catalogBooks.id, id))
    .get();
  return row?.favicon ? Buffer.from(row.favicon, "base64") : null;
}

interface IndexedBook {
  book: Book;
  text: string;
  languages: string[];
  tags: string[];
}

interface CatalogCache {
  entries: IndexedBook[];
  languages: string[];
  categories: string[];
  lastSync: Date | null;
}

let cache: CatalogCache | null = null;

/** Lowercase and strip accents so "ecole" finds "École" */
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort();
}

/** The current catalog, kept in memory so browsing never scans the database */
function getCatalog(): CatalogCache {
  if (cache) return cache;

  const books = db
    .select(bookColumns)
    .from(catalogBooks)
    .where(isNotNull(catalogBooks.syncedAt))
    .all();
  const lastSync = books.reduce(
    (latest, book) => Math.max(latest, book.syncedAt?.getTime() ?? 0),
    0
  );

  const collator = new Intl.Collator("en", { numeric: true });
  const entries = books
    .sort(
      (a, b) =>
        collator.compare(a.title, b.title) || (a.url ?? "").localeCompare(b.url ?? "")
    )
    .map((book) => ({
      book,
      text: normalize(`${book.title}\n${book.description ?? ""}\n${book.name}`),
      languages: splitList(book.language, ","),
      tags: splitList(book.tags, ";"),
    }));

  cache = {
    entries,
    languages: sortedUnique(entries.flatMap((entry) => entry.languages)),
    categories: sortedUnique(entries.flatMap((entry) => entry.book.category ?? [])),
    lastSync: lastSync > 0 ? new Date(lastSync) : null,
  };
  return cache;
}

export function getCurrentBooks(): Book[] {
  return getCatalog().entries.map((entry) => entry.book);
}

export function getCatalogStats() {
  const { entries, lastSync } = getCatalog();
  return { totalBooks: entries.length, lastSync };
}

export function getUniqueLanguages(): string[] {
  return getCatalog().languages;
}

export function getUniqueCategories(): string[] {
  return getCatalog().categories;
}

export interface SearchFilters {
  query?: string;
  language?: string;
  category?: string;
  tags?: string[]; // Books matching any of these tags
}

/** Every search word has to appear somewhere in the title, description or name */
export function searchBooks(filters: SearchFilters): Book[] {
  const { language, category, tags = [] } = filters;
  const words = splitList(normalize(filters.query ?? ""), " ");

  return getCatalog()
    .entries.filter(
      (entry) =>
        (!language || entry.languages.includes(language)) &&
        (!category || entry.book.category === category) &&
        (tags.length === 0 || tags.some((tag) => entry.tags.includes(tag))) &&
        words.every((word) => entry.text.includes(word))
    )
    .map((entry) => entry.book);
}

export function getAvailableTags(
  filters: Pick<SearchFilters, "language" | "category">
): string[] {
  const { language, category } = filters;
  return sortedUnique(
    getCatalog().entries.flatMap((entry) =>
      (!language || entry.languages.includes(language)) &&
      (!category || entry.book.category === category)
        ? entry.tags
        : []
    )
  );
}
