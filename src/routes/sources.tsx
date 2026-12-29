import { Hono, type Context } from "hono";
import { DownloadCount, Layout } from "../components/Layout.js";
import { Icon } from "../components/Icon.js";
import { formatCount, formatMonth } from "../components/format.js";
import {
  getArchiveFiles,
  parseArchiveUrl,
  searchArchive,
  type ArchiveItem,
} from "../services/archive.js";
import { formatBytes } from "../services/disk.js";
import { addLink, parseLink } from "../services/links.js";
import { requestWebsite } from "../services/zimit.js";

const app = new Hono();

function ErrorText({ error }: { error: unknown }) {
  return (
    <p class="error-text" role="alert">
      {(error as Error).message}
    </p>
  );
}

const showDownloads = (c: Context) => {
  c.header("HX-Redirect", "/downloads");
  return c.body(null, 204);
};

function ArchiveFiles({
  title,
  files,
}: Awaited<ReturnType<typeof getArchiveFiles>>) {
  if (files.length === 0) {
    return <p class="muted small">There are no ZIM files in this upload.</p>;
  }
  return (
    <ul class="files">
      {files.map((file) => (
        <li>
          <span class="file-name">{file.name}</span>
          <form
            hx-post="/sources/archive/download"
            hx-swap="outerHTML"
            hx-disabled-elt="find button"
          >
            <input type="hidden" name="url" value={file.url} />
            <input type="hidden" name="title" value={title} />
            <button class="button soft">
              <Icon name="download" />
              Download
              <span class="size">{formatBytes(file.size)}</span>
            </button>
          </form>
        </li>
      ))}
    </ul>
  );
}

function ArchiveResult({ item }: { item: ArchiveItem }) {
  const { id, title, description, creator, date, downloads } = item;
  return (
    <li class="item upload">
      <div>
        <h3>{title}</h3>
        {description && (
          <p class="description">
            {description.length > 200
              ? `${description.slice(0, 200)}...`
              : description}
          </p>
        )}
        <div class="facts">
          {creator && <span>By {creator}</span>}
          {date && <span>{formatMonth(date)}</span>}
          <span>{formatCount(downloads)} downloads</span>
          <a
            href={`https://archive.org/details/${encodeURIComponent(id)}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            Show on archive.org
            <Icon name="external" size={13} />
          </a>
        </div>
      </div>
      <div class="upload-files">
        <button
          class="button"
          hx-get={`/sources/archive/files?id=${encodeURIComponent(id)}`}
          hx-target="closest .upload-files"
          hx-swap="innerHTML"
          hx-disabled-elt="this"
        >
          <Icon name="files" />
          Show files
        </button>
      </div>
    </li>
  );
}

app.get("/", (c) => {
  const query = c.req.query("q")?.trim() ?? "";

  return c.html(
    <Layout title="More sources" activeNav="sources">
      <div class="page-head">
        <div>
          <h1>More sources</h1>
          <p>
            Get ZIM files that are not in the Kiwix catalog. They show up in your
            library like all others, but without automatic updates.
          </p>
        </div>
      </div>

      <section class="section">
        <h2>
          <Icon name="globe" />
          Save a website
        </h2>
        <p>
          Zimit, a free service by Kiwix, turns the website into a ZIM file.
          This can take a few hours. It is downloaded when it is ready.
        </p>
        <form
          class="one-line"
          hx-post="/sources/website"
          hx-target="#website-result"
          hx-disabled-elt="find button"
        >
          <input
            type="text"
            inputmode="url"
            name="url"
            placeholder="https://example.com"
            aria-label="Address of the website"
            autocapitalize="none"
            required
          />
          <button class="button primary">Save website</button>
        </form>
        <div id="website-result"></div>
        <p class="small">
          Up to 4 GB and 2 hours of loading pages, one website at a time. Zimit
          sees the address, and only gets pages that need no login.
        </p>
      </section>

      <section class="section">
        <h2>
          <Icon name="link" />
          Add from a link
        </h2>
        <p>Paste the address of a ZIM file on any server.</p>
        <form
          class="one-line"
          hx-post="/sources/link"
          hx-target="#link-result"
          hx-disabled-elt="find button"
        >
          <input
            type="url"
            name="url"
            placeholder="https://example.com/file.zim"
            aria-label="Link to a ZIM file"
            required
          />
          <button class="button primary">Download</button>
        </form>
        <div id="link-result"></div>
      </section>

      <section class="section">
        <h2>
          <Icon name="archive" />
          Search the Internet Archive
        </h2>
        <p>
          Anyone can upload there and Kiwix doesn't check the files, so look at
          who made them. Old copies of Wikipedia and others are left out
          unless you search for them.
        </p>
        <form
          class="one-line"
          role="search"
          action="/sources"
          hx-get="/sources/archive"
          hx-trigger={query ? "submit, load" : "submit"}
          hx-target="#archive-results"
          hx-disabled-elt="find button"
        >
          <input
            type="search"
            name="q"
            value={query}
            placeholder="Leave empty for the most downloaded"
            aria-label="Search the Internet Archive"
          />
          <button class="button primary">Search</button>
        </form>
        <div id="archive-results"></div>
      </section>
    </Layout>
  );
});

app.post("/link", async (c) => {
  const { url } = await c.req.parseBody();
  try {
    const link = parseLink(String(url ?? "").trim());
    // The page of an upload instead of one of its files: let the user choose
    const upload = parseArchiveUrl(link);
    if (upload && !upload.file) {
      return c.html(<ArchiveFiles {...await getArchiveFiles(upload.id)} />);
    }
    await addLink(link.href);
    return showDownloads(c);
  } catch (err) {
    return c.html(<ErrorText error={err} />);
  }
});

app.post("/website", async (c) => {
  const { url } = await c.req.parseBody();
  try {
    await requestWebsite(String(url ?? "").trim());
    return showDownloads(c);
  } catch (err) {
    return c.html(<ErrorText error={err} />);
  }
});

app.get("/archive", async (c) => {
  try {
    const { items, total } = await searchArchive(c.req.query("q") ?? "");
    if (items.length === 0) {
      return c.html(<p class="muted">Nothing found. Try fewer words.</p>);
    }
    return c.html(
      <>
        <p class="small">
          {total > items.length
            ? `The ${items.length} most downloaded of ${total.toLocaleString("en")} uploads. Add a word to narrow it down.`
            : `${total} ${total === 1 ? "upload" : "uploads"}`}
        </p>
        <ul class="list">
          {items.map((item) => (
            <ArchiveResult item={item} />
          ))}
        </ul>
      </>
    );
  } catch (err) {
    return c.html(<ErrorText error={err} />);
  }
});

app.get("/archive/files", async (c) => {
  try {
    const result = await getArchiveFiles(c.req.query("id") ?? "");
    return c.html(<ArchiveFiles {...result} />);
  } catch (err) {
    return c.html(<ErrorText error={err} />);
  }
});

// Stays on the page, so the search results are not lost
app.post("/archive/download", async (c) => {
  const { url, title } = await c.req.parseBody();
  try {
    await addLink(String(url), { title: String(title ?? "") });
    return c.html(
      <>
        <a href="/downloads">Added to downloads</a>
        <DownloadCount outOfBand />
      </>
    );
  } catch (err) {
    return c.html(<ErrorText error={err} />);
  }
});

export default app;
