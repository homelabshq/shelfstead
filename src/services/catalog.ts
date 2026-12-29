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
import {
  correctQuery,
  createIndex,
  createVocabulary,
  parseQuery,
  score,
  type Query,
  type SearchIndex,
} from "./search.js";
import { getTopic, OTHER_TOPIC, topicKeywords } from "./topics.js";

/**
 * Books from a link instead of the catalog have an id with this prefix. They
 * have no sync time, so they count as outdated and searches don't show them.
 */
export const LINK_PREFIX = "link:";

export const isLinkedBook = (book: { id: string }) =>
  book.id.startsWith(LINK_PREFIX);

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
  languages: string[];
  topic: string;
  index: SearchIndex;
}

interface CatalogCache {
  entries: IndexedBook[];
  languages: string[];
  vocabulary: Map<string, number>;
  lastSync: Date | null;
}

let cache: CatalogCache | null = null;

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

  const entries = books.map((book) => {
    const tags = splitList(book.tags, ";");
    const topic = getTopic(book.name, book.category, tags);
    return {
      book,
      languages: splitList(book.language, ","),
      topic,
      index: createIndex({
        title: book.title,
        name: book.name,
        keywords: [...tags, book.creator ?? "", topicKeywords(topic)].join(" "),
        description: book.description ?? "",
        articleCount: book.articleCount ?? 0,
      }),
    };
  });

  cache = {
    entries,
    languages: [...new Set(entries.flatMap((entry) => entry.languages))].sort(),
    vocabulary: createVocabulary(entries.map((entry) => entry.index)),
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

export interface BookGroup {
  title: string;
  topic: string;
  variants: Book[]; // Largest first
}

export const SORT_ORDERS = ["relevance", "articles", "newest", "smallest", "title"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export interface SearchFilters {
  query?: string;
  language?: string;
  topic?: string;
  sort?: SortOrder;
}

export interface SearchResult {
  groups: BookGroup[];
  /** Number of results per topic, ignoring the topic filter. Most first. */
  topics: { id: string; count: number }[];
  /** What was searched for instead, if the query had no results but typos */
  correctedQuery: string | null;
  /** No book has all the words, so these have only some of them */
  isPartial: boolean;
  /** Results in all languages, if there are none in the selected one */
  otherLanguages: number;
}

interface Match extends IndexedBook {
  score: number;
}

/** Combine variants of the same book (maxi, nopic, mini) */
function groupMatches(matches: Match[]): (BookGroup & { score: number })[] {
  const groups = new Map<string, BookGroup & { score: number }>();
  for (const { book, topic, score } of matches) {
    const key = groupKey(book);
    const group = groups.get(key);
    if (group) {
      group.variants.push(book);
      group.score = Math.max(group.score, score);
    } else {
      groups.set(key, { title: book.title, topic, variants: [book], score });
    }
  }
  for (const { variants } of groups.values()) {
    variants.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
  }
  return [...groups.values()];
}

const groupKey = (book: Book) => `${book.name}\n${book.language}`;

/** The given book and its other variants */
export function getVariants(book: Book): Book[] {
  const key = groupKey(book);
  const matches = getCatalog().entries.filter(
    (entry) => groupKey(entry.book) === key
  );
  const group = groupMatches(matches.map((entry) => ({ ...entry, score: 0 })))[0];
  // A book Kiwix has replaced is no longer part of the current catalog
  return group?.variants.some(({ id }) => id === book.id) ? group.variants : [book];
}

function findMatches(query: Query, matchAny: boolean): Match[] {
  return getCatalog()
    .entries.map((entry) => ({
      ...entry,
      score:
        query.words.length > 0
          ? score(entry.index, query, matchAny)
          : entry.index.popularity,
    }))
    .filter((match) => match.score > 0 || query.words.length === 0);
}

const collator = new Intl.Collator("en", { numeric: true });

const COMPARE: Record<SortOrder, (a: BookGroup & { score: number }, b: BookGroup & { score: number }) => number> = {
  relevance: (a, b) => b.score - a.score,
  articles: (a, b) =>
    (b.variants[0].articleCount ?? 0) - (a.variants[0].articleCount ?? 0),
  newest: (a, b) =>
    (b.variants[0].date ?? "").localeCompare(a.variants[0].date ?? ""),
  smallest: (a, b) =>
    (a.variants.at(-1)!.size ?? 0) - (b.variants.at(-1)!.size ?? 0),
  title: () => 0,
};

export function searchBooks(filters: SearchFilters): SearchResult {
  const { language, topic, sort = "relevance" } = filters;
  const query = parseQuery(filters.query ?? "");

  let correctedQuery: string | null = null;
  let isPartial = false;
  let matches = findMatches(query, false);
  if (matches.length === 0) {
    correctedQuery = correctQuery(query, getCatalog().vocabulary);
    if (correctedQuery) matches = findMatches(parseQuery(correctedQuery), false);
  }
  if (matches.length === 0 && query.words.length > 1) {
    isPartial = true;
    matches = findMatches(parseQuery(correctedQuery ?? query.text), true);
  }

  const inLanguage = matches
    .filter((match) => !language || match.languages.includes(language))
    .map((match) =>
      // Books mainly in another language shouldn't come before native ones
      language && match.languages[0] !== language
        ? { ...match, score: match.score - 2 }
        : match
    );

  const all = groupMatches(inLanguage);
  const counts = new Map<string, number>();
  for (const group of all) {
    counts.set(group.topic, (counts.get(group.topic) ?? 0) + 1);
  }

  return {
    groups: all
      .filter((group) => !topic || group.topic === topic)
      .sort(
        (a, b) => COMPARE[sort](a, b) || collator.compare(a.title, b.title)
      ),
    topics: [...counts]
      .map(([id, count]) => ({ id, count }))
      .sort(
        (a, b) =>
          Number(a.id === OTHER_TOPIC) - Number(b.id === OTHER_TOPIC) ||
          b.count - a.count
      ),
    correctedQuery,
    isPartial,
    otherLanguages:
      language && inLanguage.length === 0 ? groupMatches(matches).length : 0,
  };
}
