import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { DownloadCount, Layout } from "../components/Layout.js";
import { Icon } from "../components/Icon.js";
import { Transfer } from "../components/Transfer.js";
import { formatCount, formatMonth } from "../components/format.js";
import {
  searchBooks,
  getCatalogStats,
  getUniqueLanguages,
  getBookById,
  getBookIcon,
  getVariants,
  SORT_ORDERS,
  type Book,
  type BookGroup,
  type SearchFilters,
  type SearchResult,
  type SortOrder,
} from "../services/catalog.js";
import {
  CANCELLED,
  startDownload,
  getDownloads,
  type DownloadView,
} from "../services/downloader.js";
import { formatBytes, getDiskSpace, hasEnoughSpace } from "../services/disk.js";
import { getSetting } from "../services/settings.js";
import { getLibraryStatusMap, type LibraryStatus } from "../services/library.js";
import { languageName, preferredLanguage } from "../services/languages.js";
import { topicLabel } from "../services/topics.js";
import { parseZimName, variantLabel } from "../services/zim-name.js";

const app = new Hono();

const PAGE_SIZE = 30;
const LANGUAGE_COOKIE = "zim-language";

type Filters = Required<SearchFilters>;

function readFilters(c: Context): Filters {
  const sort = c.req.query("sort") as SortOrder;
  return {
    query: c.req.query("q")?.trim() ?? "",
    language: c.req.query("lang") ?? "",
    topic: c.req.query("topic") ?? "",
    sort: SORT_ORDERS.includes(sort) ? sort : "relevance",
  };
}

function buildUrl(path: string, filters: Filters, offset = 0): string {
  const params = new URLSearchParams();
  if (filters.query) params.set("q", filters.query);
  // Always present: a missing language means "use the remembered one"
  params.set("lang", filters.language);
  if (filters.topic) params.set("topic", filters.topic);
  if (filters.sort !== "relevance") params.set("sort", filters.sort);
  if (offset > 0) params.set("offset", String(offset));
  return `${path}?${params}`;
}

const plural = (count: number, word: string) =>
  `${count.toLocaleString("en")} ${word}${count === 1 ? "" : "s"}`;

const bookSize = (book: Book) => formatBytes((book.size ?? 0) * 1024);

const versionName = (book: Book) => variantLabel(book.url ?? "") ?? "Standard";

/** "English", or "English and 3 more" */
function languageSummary(codes: string): string {
  const [first, ...others] = codes.split(",").map((code) => code.trim());
  return others.length > 0
    ? `${languageName(first)} and ${others.length} more`
    : languageName(first);
}

interface BookStates {
  library: Map<string, LibraryStatus>;
  downloads: Map<string | null, DownloadView>;
  /** Free disk space in bytes, or null if unknown */
  free: number | null;
}

const getBookStates = async (): Promise<BookStates> => ({
  library: getLibraryStatusMap(),
  downloads: new Map(getDownloads().map((d) => [d.bookId, d])),
  free: await getDiskSpace(getSetting("downloadFolder")).then(
    ({ available }) => available,
    () => null
  ),
});

function DownloadForm({
  id,
  title,
  books,
  label,
  primary,
  free,
}: {
  /** The focus moves on to what has the same id after the download starts */
  id: string;
  title: string;
  books: Book[];
  label: string;
  primary: boolean;
  free: number | null;
}) {
  const fits = (book: Book) =>
    free === null || hasEnoughSpace(free, (book.size ?? 0) * 1024);
  // Versions are sorted by size, so this is the best one there is space for
  const suggested = books.find(fits);

  return (
    <form
      hx-post="/browse/download"
      hx-target="closest .actions"
      hx-swap="outerHTML"
      hx-disabled-elt="find button"
    >
      {books.length > 1 ? (
        <select id={`version-${id}`} name="book" aria-label={`Version of ${title}`}>
          {books.map((book) => (
            <option value={book.id} selected={book === suggested}>
              {versionName(book)} · {bookSize(book)}
              {suggested && !fits(book) && " (too big)"}
            </option>
          ))}
        </select>
      ) : (
        <input type="hidden" name="book" value={books[0].id} />
      )}
      <button
        id={id}
        class={primary ? "button soft" : "button"}
        aria-label={
          books.length > 1
            ? `${label} ${title}`
            : `${label} ${bookSize(books[0])}: ${title}`
        }
      >
        <Icon name="download" />
        {label}{" "}
        {books.length === 1 && <span class="size">{bookSize(books[0])}</span>}
      </button>
      {!suggested && free !== null && (
        <p class="small muted">Too big: you have {formatBytes(free)} free</p>
      )}
    </form>
  );
}

const isActive = ({ status }: DownloadView) =>
  status === "queued" || status === "downloading";

/** Refreshes itself, and everything around it once the download has ended */
function Progress({ download }: { download: DownloadView }) {
  return (
    <div
      hx-get={isActive(download) ? `/browse/progress/${download.bookId}` : undefined}
      hx-trigger={isActive(download) ? "every 2s" : undefined}
      hx-swap="outerHTML"
    >
      <Transfer download={download} />
    </div>
  );
}

/** What can be done with a book: download, follow the progress, or go to the file */
function BookActions({
  variants,
  states,
  error,
}: {
  variants: Book[];
  states: BookStates;
  error?: string;
}) {
  const isSingle = variants.length === 1;
  const { id, title } = variants[0];
  const mainId = `go-${id}`;
  const running: { book: Book; download: DownloadView }[] = [];
  const owned: { book: Book; status: LibraryStatus }[] = [];
  const available: Book[] = [];
  let message = error;

  for (const book of variants) {
    const download = states.downloads.get(book.id);
    const status = states.library.get(book.id);
    if (download && /^(queued|downloading|paused)$/.test(download.status)) {
      running.push({ book, download });
    } else if (status) {
      owned.push({ book, status });
    } else {
      available.push(book);
    }
    if (download?.status === "failed" && download.error !== CANCELLED) {
      message ??= download.error ?? undefined;
    }
  }

  const hasOne = running.length > 0 || owned.length > 0;

  return (
    <div class="actions" id={`actions-${id}`}>
      {running.map(({ book, download }, i) => (
        <div>
          {!isSingle && <div class="small muted">{versionName(book)}</div>}
          <Progress download={download} />
          <a
            class="small"
            id={i === 0 ? mainId : undefined}
            href="/downloads"
          >
            Manage download
          </a>
        </div>
      ))}
      {owned.map(({ book, status }, i) => (
        <div>
          <div class="small">
            <span class="tag good">
              <Icon name="check" size={14} />
              In your library
            </span>{" "}
            {!isSingle && <span class="muted">{versionName(book)}</span>}
          </div>
          <div class="actions owned">
            {status.hasUpdate && (
              <DownloadForm
                id={`update-${book.id}`}
                title={title}
                books={[book]}
                label="Update"
                primary
                free={states.free}
              />
            )}
            <a
              class="button"
              id={running.length === 0 && i === 0 ? mainId : undefined}
              href={`/library#zim-${status.localZimId}`}
            >
              <Icon name="library" />
              Show in library
            </a>
          </div>
        </div>
      ))}
      {available.length > 0 &&
        (hasOne ? (
          <details>
            <summary class="small muted">Other versions</summary>
            <DownloadForm
              id={`other-${id}`}
              title={title}
              books={available}
              label="Download"
              primary={false}
              free={states.free}
            />
          </details>
        ) : (
          <DownloadForm
            id={mainId}
            title={title}
            books={available}
            label={message ? "Try again" : "Download"}
            primary
            free={states.free}
          />
        ))}
      {message && (
        <p class="small error-text" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}

function BookItem({
  group,
  language,
  states,
}: {
  group: BookGroup;
  language: string;
  states: BookStates;
}) {
  const { title, topic, variants } = group;
  const [book] = variants;
  const contents = [
    book.hasPictures && "pictures",
    book.hasVideos && "videos",
  ].filter(Boolean);
  const onlineName = parseZimName(book.url ?? book.name).series;

  return (
    <li class="item">
      {book.hasIcon ? (
        <img src={`/browse/icon/${book.id}`} alt="" loading="lazy" />
      ) : (
        <div class="no-icon">
          <Icon name="book" size={22} />
        </div>
      )}
      <div>
        <h3>{title}</h3>
        {book.description && <p class="description">{book.description}</p>}
        <div class="facts">
          <span class="tag">{topicLabel(topic)}</span>
          {book.language && book.language !== language && (
            <span title={book.language.split(",").map(languageName).join(", ")}>
              {languageSummary(book.language)}
            </span>
          )}
          {book.articleCount ? (
            <span title={plural(book.articleCount, "article")}>
              {formatCount(book.articleCount)}{" "}
              {book.articleCount === 1 ? "article" : "articles"}
            </span>
          ) : null}
          {variants.length === 1 && contents.length > 0 && (
            <span>With {contents.join(" and ")}</span>
          )}
          {book.date && <span>{formatMonth(book.date)}</span>}
          <a
            href={`https://library.kiwix.org/viewer#${encodeURIComponent(onlineName)}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Preview online: ${title}`}
          >
            Preview online
            <Icon name="external" size={13} />
          </a>
        </div>
      </div>
      <BookActions variants={variants} states={states} />
    </li>
  );
}

/** One page of results, followed by a placeholder that loads the next one */
async function BookItems({
  groups,
  filters,
  offset,
}: {
  groups: BookGroup[];
  filters: Filters;
  offset: number;
}) {
  const states = await getBookStates();
  const nextOffset = offset + PAGE_SIZE;

  return (
    <>
      {groups.slice(offset, nextOffset).map((group) => (
        <BookItem group={group} language={filters.language} states={states} />
      ))}
      {nextOffset < groups.length && (
        <li
          class="load-more"
          hx-get={buildUrl("/browse/more", filters, nextOffset)}
          hx-trigger="revealed"
          hx-swap="outerHTML"
        >
          Loading more...
        </li>
      )}
    </>
  );
}

function FilterPanel({
  filters,
  result,
}: {
  filters: Filters;
  result: SearchResult;
}) {
  const languages = getUniqueLanguages()
    .map((code) => ({ code, label: languageName(code) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const total = result.topics.reduce((sum, { count }) => sum + count, 0);
  const topics = [{ id: "", label: "All topics", count: total }].concat(
    result.topics.map(({ id, count }) => ({ id, label: topicLabel(id), count }))
  );
  // Keep the selected topic visible, or there would be no way to see why
  // nothing is found
  if (!topics.some(({ id }) => id === filters.topic)) {
    topics.push({
      id: filters.topic,
      label: topicLabel(filters.topic),
      count: 0,
    });
  }

  return (
    <div class="filters">
      <div>
        <label class="label" for="lang">
          Language
        </label>
        <select
          id="lang"
          name="lang"
          form="find"
          onchange="this.form.requestSubmit()"
        >
          <option value="">All languages</option>
          {languages.map(({ code, label }) => (
            <option value={code} selected={code === filters.language}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <fieldset>
        <legend>Topic</legend>
        <div class="topics">
          {topics.map(({ id, label, count }) => (
            <label class="topic">
              <input
                class="visually-hidden"
                type="radio"
                id={`topic-${id || "all"}`}
                name="topic"
                value={id}
                form="find"
                checked={id === filters.topic}
                onchange="this.form.requestSubmit()"
              />
              <span>{label}</span>
              <span>{count.toLocaleString("en")}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

function SortSelect({ filters }: { filters: Filters }) {
  const labels: Record<SortOrder, string> = {
    // Without a search, the books with the most content come first
    relevance: filters.query ? "Best match" : "Most articles",
    articles: "Most articles",
    newest: "Newest",
    smallest: "Smallest download",
    title: "Title",
  };
  return (
    <label>
      <span class="sort-label">Sort by</span>
      <select
        id="sort"
        name="sort"
        form="find"
        onchange="this.form.requestSubmit()"
      >
        {SORT_ORDERS.filter((id) => filters.query || id !== "articles").map(
          (id) => (
            <option value={id} selected={id === filters.sort}>
              {labels[id]}
            </option>
          )
        )}
      </select>
    </label>
  );
}

function NoResults({
  filters,
  result,
}: {
  filters: Filters;
  result: SearchResult;
}) {
  const inOtherTopics = result.topics.reduce((sum, t) => sum + t.count, 0);
  const language = languageName(filters.language);

  return (
    <div class="empty">
      <input type="hidden" name="sort" value={filters.sort} form="find" />
      <h2>
        {filters.query ? `Nothing found for "${filters.query}"` : "Nothing found"}
        {filters.topic && inOtherTopics > 0
          ? ` in ${topicLabel(filters.topic)}`
          : result.otherLanguages > 0 && ` in ${language}`}
      </h2>
      <p>
        {inOtherTopics > 0 || result.otherLanguages > 0
          ? "There are results outside your filters."
          : "Try a more general word, such as a subject or the name of a website."}
      </p>
      <div class="buttons">
        {inOtherTopics > 0 ? (
          <a
            class="button primary"
            href={buildUrl("/browse", { ...filters, topic: "" })}
          >
            Show {plural(inOtherTopics, "result")} in all topics
          </a>
        ) : result.otherLanguages > 0 ? (
          <a
            class="button primary"
            href={buildUrl("/browse", { ...filters, language: "", topic: "" })}
          >
            Show {plural(result.otherLanguages, "result")} in all languages
          </a>
        ) : (
          <a
            class="button"
            href={buildUrl("/browse", { ...filters, query: "", topic: "" })}
          >
            Show everything
          </a>
        )}
        {filters.query && (
          <a
            class="button"
            href={`/sources?${new URLSearchParams({ q: filters.query })}`}
          >
            Search the Internet Archive
          </a>
        )}
      </div>
    </div>
  );
}

/** Explains the app until there is something in it */
function FirstSteps() {
  if (getDownloads().length > 0 || getLibraryStatusMap().size > 0) return null;
  return (
    <ol class="first-steps">
      <li>
        <strong>Find</strong>
        <span>Search for a subject, or pick a topic below.</span>
      </li>
      <li>
        <strong>Download</strong>
        <span>It continues even if you close this page.</span>
      </li>
      <li>
        <strong>Read</strong>
        <span>Open it from My library, with or without internet.</span>
      </li>
    </ol>
  );
}

function Results({ filters }: { filters: Filters }) {
  const result = searchBooks(filters);
  const { groups, correctedQuery, isPartial } = result;

  return (
    <div id="browse" class="browse">
      <FilterPanel filters={filters} result={result} />
      <section aria-label="Results">
        {groups.length === 0 ? (
          <NoResults filters={filters} result={result} />
        ) : (
          <>
            <div class="results-head">
              <h2>
                <span role="status">
                  {plural(groups.length, filters.query ? "result" : "book")}
                </span>
              </h2>
              <SortSelect filters={filters} />
            </div>
            {(correctedQuery || isPartial) && (
              <p class="notice">
                Nothing found for "{filters.query}".{" "}
                {isPartial ? (
                  "These match some of the words."
                ) : (
                  <>
                    Showing results for{" "}
                    <a
                      href={buildUrl("/browse", {
                        ...filters,
                        query: correctedQuery ?? "",
                      })}
                    >
                      {correctedQuery}
                    </a>{" "}
                    instead.
                  </>
                )}
              </p>
            )}
            <ul class="list">
              <BookItems groups={groups} filters={filters} offset={0} />
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

app.get("/", (c) => {
  const filters = readFilters(c);
  const languages = getUniqueLanguages();

  if (languages.length === 0 && getCatalogStats().totalBooks === 0) {
    return c.html(
      <Layout title="Find" activeNav="browse">
        <div
          class="empty"
          hx-get="/browse"
          hx-trigger="every 5s"
          hx-target="main"
          hx-select="main"
          hx-swap="outerHTML"
        >
          <h1>Getting the list of books</h1>
          <p>
            This takes about a minute the first time. The books show up here by
            themselves. If they don't, click Check now in the{" "}
            <a href="/settings">settings</a> to see what is wrong.
          </p>
        </div>
      </Layout>
    );
  }

  // Remember the language between visits
  if (c.req.query("lang") !== undefined) {
    setCookie(c, LANGUAGE_COOKIE, filters.language, {
      maxAge: 365 * 24 * 60 * 60,
      sameSite: "Lax",
      httpOnly: true,
    });
  } else {
    const remembered = getCookie(c, LANGUAGE_COOKIE);
    filters.language =
      remembered === "" || (remembered && languages.includes(remembered))
        ? remembered
        : preferredLanguage(c.req.header("accept-language"), languages);
  }

  return c.html(
    <Layout title="Find" activeNav="browse">
      <div class="page-head">
        <div>
          <h1>Find something to read offline</h1>
          <p>
            Wikipedia, manuals, courses, books and whole websites. Download them
            once and read them without internet.
          </p>
        </div>
      </div>
      <FirstSteps />
      <form
        id="find"
        class="search"
        role="search"
        action="/browse"
        hx-get="/browse"
        hx-trigger="submit, input changed delay:300ms from:#q"
        hx-target="#browse"
        hx-select="#browse"
        hx-swap="outerHTML"
        hx-replace-url="true"
        hx-sync="this:replace"
        hx-indicator="#browse"
      >
        <Icon name="search" size={22} />
        <input
          type="search"
          id="q"
          name="q"
          value={filters.query}
          placeholder="Search, e.g. medicine, python or repair"
          aria-label="Search the catalog"
          autocomplete="off"
        />
      </form>
      <Results filters={filters} />
    </Layout>
  );
});

// Further result pages, loaded while scrolling
app.get("/more", (c) => {
  const filters = readFilters(c);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  return c.html(
    <BookItems
      groups={searchBooks(filters).groups}
      filters={filters}
      offset={offset}
    />
  );
});

app.get("/icon/:id", (c) => {
  const icon = getBookIcon(c.req.param("id"));
  if (!icon) return c.notFound();
  // Ids are unique per release, so an icon never changes
  return c.body(new Uint8Array(icon), 200, {
    "Content-Type": "image/png",
    "Cache-Control": "public, max-age=31536000, immutable",
  });
});

async function renderActions(c: Context, bookId: string, error?: string) {
  const book = getBookById(bookId);
  if (!book) return c.text("This book is no longer in the catalog.", 404);
  return c.html(
    <>
      <BookActions
        variants={getVariants(book)}
        states={await getBookStates()}
        error={error}
      />
      <DownloadCount outOfBand />
    </>
  );
}

app.post("/download", async (c) => {
  const { book } = await c.req.parseBody();
  const bookId = String(book);
  try {
    await startDownload(bookId);
    return renderActions(c, bookId);
  } catch (err) {
    return renderActions(c, bookId, (err as Error).message);
  }
});

app.get("/progress/:id", (c) => {
  const bookId = c.req.param("id");
  const book = getBookById(bookId);
  const download = getDownloads().find((d) => d.bookId === bookId);
  if (download && isActive(download)) {
    return c.html(<Progress download={download} />);
  }
  if (book) c.header("HX-Retarget", `#actions-${getVariants(book)[0].id}`);
  return renderActions(c, bookId);
});

export default app;
