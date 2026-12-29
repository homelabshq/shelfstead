import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { Layout } from "../components/Layout.js";
import {
  searchBooks,
  getCatalogStats,
  getUniqueLanguages,
  getUniqueCategories,
  getAvailableTags,
  getBookById,
  getBookIcon,
  groupVariants,
  type Book,
  type BookGroup,
  type SearchFilters,
} from "../services/catalog.js";
import {
  startDownload,
  getDownloadByBookId,
  getDownloads,
  type DownloadView,
} from "../services/downloader.js";
import { formatBytes } from "../services/disk.js";
import { getLibraryStatusMap, type LibraryStatus } from "../services/library.js";
import { languageName } from "../services/languages.js";
import { parseZimName, variantLabel } from "../services/zim-name.js";

const app = new Hono();

const PAGE_SIZE = 30;
const LANGUAGE_COOKIE = "zim-language";

type Filters = Required<SearchFilters>;

function readFilters(c: Context): Filters {
  return {
    query: c.req.query("q")?.trim() ?? "",
    language: c.req.query("lang") ?? "",
    category: c.req.query("category") ?? "",
    tags: c.req.queries("tag")?.filter(Boolean) ?? [],
  };
}

function buildUrl(path: string, filters: Filters, offset = 0): string {
  const params = new URLSearchParams();
  if (filters.query) params.set("q", filters.query);
  // Always present: a missing language means "use the remembered one"
  params.set("lang", filters.language);
  if (filters.category) params.set("category", filters.category);
  for (const tag of filters.tags) params.append("tag", tag);
  if (offset > 0) params.set("offset", String(offset));
  return `${path}?${params}`;
}

interface BookActionsProps {
  book: Book;
  libraryStatus?: LibraryStatus;
  download?: DownloadView | null;
  error?: string;
}

/** The footer of a book card: download button, progress or library link */
function BookActions({ book, libraryStatus, download, error }: BookActionsProps) {
  const id = `book-actions-${book.id}`;
  const size = formatBytes((book.size ?? 0) * 1024);
  const isActive =
    download?.status === "downloading" || download?.status === "queued";

  if (!error && download && (isActive || download.status === "paused")) {
    const isPaused = download.status === "paused";
    return (
      <div
        id={id}
        hx-get={`/browse/download/${book.id}/status`}
        hx-trigger={isActive ? "every 2s" : undefined}
        hx-swap="outerHTML"
      >
        <div class="d-flex justify-content-between align-items-center mb-1">
          <small class={isPaused ? "text-warning" : "text-muted"}>
            {isPaused
              ? "Paused"
              : download.status === "queued"
                ? "Queued..."
                : "Downloading"}
          </small>
          <a href="/downloads" class="small">
            Manage
          </a>
        </div>
        <div class="progress" style="height: 20px;">
          <div
            class={`progress-bar ${isPaused ? "bg-warning" : "progress-bar-striped progress-bar-animated"}`}
            style={`width: ${download.percentage}%`}
          >
            {download.percentage.toFixed(0)}%
          </div>
        </div>
      </div>
    );
  }

  if (!error && libraryStatus && !libraryStatus.hasUpdate) {
    return (
      <div id={id}>
        <a
          href={`/library#zim-${libraryStatus.localZimId}`}
          class="btn btn-sm btn-primary w-100"
        >
          Manage in Library
        </a>
      </div>
    );
  }

  const message =
    error ?? (download?.status === "failed" ? download.error : undefined);
  const action = message
    ? { label: "Retry Download", style: "btn-danger" }
    : libraryStatus
      ? { label: "Update Available", style: "btn-warning" }
      : { label: "Download", style: "btn-success" };
  const onlineName = parseZimName(book.url ?? book.name).series;

  return (
    <div id={id}>
      <div class="d-flex gap-2">
        <a
          href={`https://library.kiwix.org/viewer#${encodeURIComponent(onlineName)}`}
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-sm btn-outline-info flex-grow-1"
        >
          View
        </a>
        <button
          class={`btn btn-sm ${action.style} flex-grow-1`}
          hx-post={`/browse/download/${book.id}`}
          hx-target={`#${id}`}
          hx-swap="outerHTML"
          hx-disabled-elt="this"
          hx-confirm={`Download ${book.title} (${size})?`}
        >
          {action.label}
        </button>
      </div>
      {message && <small class="text-danger">{message}</small>}
    </div>
  );
}

interface BookCardProps {
  group: BookGroup;
  libraryStatus: Map<string, LibraryStatus>;
  downloads: Map<string | null, DownloadView>;
}

function BookCard({ group, libraryStatus, downloads }: BookCardProps) {
  const { title, variants } = group;
  const [book] = variants;
  const description = book.description || "No description available";
  const actions = (variant: Book) => (
    <BookActions
      book={variant}
      libraryStatus={libraryStatus.get(variant.id)}
      download={downloads.get(variant.id)}
    />
  );

  return (
    <div class="col-md-6 col-lg-4 mb-4">
      <div class="card h-100">
        <div class="card-body">
          <div class="d-flex align-items-start mb-2">
            {book.hasIcon ? (
              <img
                src={`/browse/icon/${book.id}`}
                alt=""
                loading="lazy"
                class="me-2"
                width="32"
                height="32"
              />
            ) : null}
            <h5 class="card-title mb-0">{title}</h5>
          </div>
          <p class="card-text text-muted small">
            {description.length > 150
              ? description.slice(0, 150) + "..."
              : description}
          </p>
          <div class="mb-2 d-flex flex-wrap gap-1">
            {book.language?.split(",").map((lang) => (
              <span class="badge bg-primary">{languageName(lang.trim())}</span>
            ))}
            {variants.length === 1 && (
              <>
                <span class="badge bg-secondary">
                  {formatBytes((book.size ?? 0) * 1024)}
                </span>
                {book.hasPictures && <span class="badge bg-success">pics</span>}
                {book.hasVideos && <span class="badge bg-success">vids</span>}
              </>
            )}
          </div>
          <div class="small text-muted">
            {book.articleCount ? (
              <span class="me-3">
                {book.articleCount.toLocaleString()} articles
              </span>
            ) : null}
            {book.date && <span>Updated: {book.date}</span>}
          </div>
        </div>
        <div class="card-footer bg-transparent">
          {variants.length === 1
            ? actions(book)
            : variants.map((variant) => (
                <div class="mb-2">
                  <div class="d-flex justify-content-between small mb-1">
                    <span>
                      {variantLabel(variant.url ?? "") ??
                        parseZimName(variant.url ?? variant.name).series}
                    </span>
                    <span class="text-muted">
                      {formatBytes((variant.size ?? 0) * 1024)}
                    </span>
                  </div>
                  {actions(variant)}
                </div>
              ))}
        </div>
      </div>
    </div>
  );
}

function BookList({
  groups,
  filters,
  offset,
}: {
  groups: BookGroup[];
  filters: Filters;
  offset: number;
}) {
  if (groups.length === 0) {
    return (
      <div class="col-12">
        <div class="alert alert-info">
          No books found matching your criteria.
        </div>
      </div>
    );
  }

  const libraryStatus = getLibraryStatusMap();
  const downloads = new Map(getDownloads().map((d) => [d.bookId, d]));
  const nextOffset = offset + PAGE_SIZE;

  return (
    <>
      {groups.slice(offset, nextOffset).map((group) => (
        <BookCard
          group={group}
          libraryStatus={libraryStatus}
          downloads={downloads}
        />
      ))}
      {nextOffset < groups.length && (
        // Replaces itself with the next page once scrolled into view
        <div
          class="col-12 text-center py-3"
          hx-get={buildUrl("/browse/search", filters, nextOffset)}
          hx-trigger="revealed"
          hx-swap="outerHTML"
        >
          <div class="spinner-border text-primary" role="status">
            <span class="visually-hidden">Loading more...</span>
          </div>
        </div>
      )}
    </>
  );
}

function TagFilter({ filters }: { filters: Filters }) {
  const selected = filters.tags;
  const unselected = getAvailableTags(filters).filter(
    (tag) => !selected.includes(tag)
  );

  return (
    <div class="mb-3 d-flex align-items-center flex-wrap gap-2">
      <small class="text-muted">Tags:</small>

      {unselected.length > 0 && (
        <select
          class="form-select form-select-sm"
          style="width: auto; min-width: 150px;"
          name="tag"
          form="search-form"
          aria-label="Add tag"
          onchange="this.form.requestSubmit()"
        >
          <option value="">+ Add tag...</option>
          {unselected.map((tag) => (
            <option value={tag}>{tag}</option>
          ))}
        </select>
      )}

      {selected.length === 0 && <span class="badge bg-secondary">All Tags</span>}
      {selected.map((tag) => (
        <a
          href={buildUrl("/browse", {
            ...filters,
            tags: selected.filter((other) => other !== tag),
          })}
          class="badge bg-primary text-decoration-none"
        >
          {tag} &times;
        </a>
      ))}
    </div>
  );
}

function FilterSelect({
  name,
  label,
  options,
  selected,
}: {
  name: string;
  label: string;
  options: { value: string; label: string }[];
  selected: string;
}) {
  return (
    <select
      class="form-select"
      name={name}
      aria-label={label}
      onchange="this.form.requestSubmit()"
    >
      <option value="">{label}</option>
      {options.map((option) => (
        <option value={option.value} selected={option.value === selected}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

app.get("/", (c) => {
  const filters = readFilters(c);
  const languages = getUniqueLanguages();

  // Remember the language between visits
  if (c.req.query("lang") !== undefined) {
    setCookie(c, LANGUAGE_COOKIE, filters.language, {
      maxAge: 365 * 24 * 60 * 60,
      sameSite: "Lax",
      httpOnly: true,
    });
  } else {
    const remembered = getCookie(c, LANGUAGE_COOKIE) ?? "";
    if (languages.includes(remembered)) filters.language = remembered;
  }

  if (getCatalogStats().totalBooks === 0) {
    return c.html(
      <Layout title="Browse - ZIM Library" activeNav="browse">
        <h1>Browse Kiwix Library</h1>
        <div class="alert alert-warning">
          <strong>The catalog is empty.</strong> It is downloaded automatically
          on first start, which can take a minute. If it doesn't show up after
          reloading this page, sync it from the{" "}
          <a href="/settings">settings</a>.
        </div>
      </Layout>
    );
  }

  const groups = groupVariants(searchBooks(filters));

  return c.html(
    <Layout title="Browse - ZIM Library" activeNav="browse">
      <h1>Browse Kiwix Library</h1>
      <p class="text-muted">
        Search and download ZIM files from the Kiwix catalog.
      </p>

      <div class="card mb-4">
        <div class="card-body">
          <form id="search-form" action="/browse">
            <div class="row g-3">
              <div class="col-md-4">
                <input
                  type="search"
                  class="form-control"
                  name="q"
                  placeholder="Search books..."
                  value={filters.query}
                />
              </div>
              <div class="col-md-3">
                <FilterSelect
                  name="lang"
                  label="All Languages"
                  options={languages
                    .map((value) => ({ value, label: languageName(value) }))
                    .sort((a, b) => a.label.localeCompare(b.label))}
                  selected={filters.language}
                />
              </div>
              <div class="col-md-3">
                <FilterSelect
                  name="category"
                  label="All Categories"
                  options={getUniqueCategories().map((value) => ({
                    value,
                    label: value.replace(/_/g, " "),
                  }))}
                  selected={filters.category}
                />
              </div>
              <div class="col-md-2">
                <button type="submit" class="btn btn-primary w-100">
                  Search
                </button>
              </div>
            </div>
            {filters.tags.map((tag) => (
              <input type="hidden" name="tag" value={tag} />
            ))}
          </form>
        </div>
      </div>

      <TagFilter filters={filters} />

      <p class="text-muted mb-3">
        {groups.length.toLocaleString()} available books
      </p>

      <div class="row">
        <BookList groups={groups} filters={filters} offset={0} />
      </div>
    </Layout>
  );
});

// Further result pages, loaded while scrolling
app.get("/search", (c) => {
  const filters = readFilters(c);
  const offset = Math.max(parseInt(c.req.query("offset") ?? "0", 10) || 0, 0);
  return c.html(
    <BookList
      groups={groupVariants(searchBooks(filters))}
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

function renderActions(c: Context, bookId: string, error?: string) {
  const book = getBookById(bookId);
  if (!book) return c.text("Book not found", 404);
  return c.html(
    <BookActions
      book={book}
      libraryStatus={getLibraryStatusMap().get(bookId)}
      download={getDownloadByBookId(bookId)}
      error={error}
    />
  );
}

app.post("/download/:id", async (c) => {
  const bookId = c.req.param("id");
  try {
    await startDownload(bookId);
    return renderActions(c, bookId);
  } catch (err) {
    return renderActions(c, bookId, (err as Error).message);
  }
});

app.get("/download/:id/status", (c) => renderActions(c, c.req.param("id")));

export default app;
