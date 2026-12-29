import {
  db,
  catalogBooks,
  downloads,
  localZims,
  settings,
  type NewCatalogBook,
} from "../db/index.js";
import { eq, getTableColumns, isNotNull, sql } from "drizzle-orm";
import { readFile } from "fs/promises";
import { Worker } from "worker_threads";
import { parseCatalog, splitList } from "./catalog-parser.js";

const LAST_SYNC_KEY = "lastCatalogSync";

/**
 * Bring the stored catalog in line with the given books. Entries hardly ever
 * change once published, so only new and changed ones are written.
 */
function storeCatalog(books: NewCatalogBook[]): number {
  const stored = new Map(
    db
      .select(bookColumns)
      .from(catalogBooks)
      .where(isNotNull(catalogBooks.syncedAt))
      .all()
      .map((book) => [book.id, book])
  );
  const compared = Object.keys(columnsWithoutIcon).filter(
    (key) => key !== "syncedAt"
  ) as (keyof NewCatalogBook & keyof Book)[];
  const changed = books.filter((book) => {
    const old = stored.get(book.id);
    return !old || compared.some((key) => (book[key] ?? null) !== old[key]);
  });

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
    for (let i = 0; i < changed.length; i += batchSize) {
      tx.insert(catalogBooks)
        .values(changed.slice(i, i + batchSize))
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

    const value = String(Date.now());
    tx.insert(settings)
      .values({ key: LAST_SYNC_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  });

  cache = null;
  console.log(`Synced ${books.length} books, ${changed.length} new or changed`);
  return books.length;
}

export function syncCatalogFromXml(xml: string): number {
  return storeCatalog(parseCatalog(xml));
}

export async function syncCatalogFromFile(filePath: string): Promise<number> {
  return syncCatalogFromXml(await readFile(filePath, "utf-8"));
}

/** Download and parse in a worker, which would block all requests otherwise */
function loadCatalog(): Promise<NewCatalogBook[]> {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  const worker = new Worker(
    new URL(`./catalog-worker.${extension}`, import.meta.url)
  );
  return new Promise((resolve, reject) => {
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("Catalog worker stopped")));
  });
}

export async function syncCatalog(): Promise<number> {
  console.log("Fetching Kiwix catalog...");
  return storeCatalog(await loadCatalog());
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
  const lastSync =
    Number(
      db.select().from(settings).where(eq(settings.key, LAST_SYNC_KEY)).get()
        ?.value
    ) ||
    // Not recorded by older versions, which updated every entry instead
    books.reduce((last, book) => Math.max(last, Number(book.syncedAt)), 0);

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
    lastSync: lastSync ? new Date(lastSync) : null,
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

export interface BookGroup {
  title: string;
  variants: Book[]; // Largest first
}

/** Combine variants of the same book (maxi, nopic, mini), keeping the order */
export function groupVariants(books: Book[]): BookGroup[] {
  const groups = new Map<string, BookGroup>();
  for (const book of books) {
    const key = `${book.name}\n${book.language}`;
    const group = groups.get(key);
    if (group) group.variants.push(book);
    else groups.set(key, { title: book.title, variants: [book] });
  }
  for (const { variants } of groups.values()) {
    variants.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  }
  return [...groups.values()];
}
