import { Hono } from "hono";
import { Layout } from "../components/Layout.js";
import { Icon } from "../components/Icon.js";
import { formatCount, formatMonth } from "../components/format.js";
import {
  getLocalLibrary,
  getLocalZim,
  scanLibrary,
  deleteLocalZim,
  type LocalZimWithCatalog,
} from "../services/library.js";
import {
  AUTO_UPDATE_MODES,
  getAutoUpdateModes,
  setAutoUpdateMode,
  type AutoUpdateMode,
} from "../services/auto-update.js";
import { isLinkedBook } from "../services/catalog.js";
import { startDownload } from "../services/downloader.js";
import { languageName } from "../services/languages.js";
import { parseZimName, variantLabel } from "../services/zim-name.js";
import { formatBytes } from "../services/disk.js";
import { getSetting } from "../services/settings.js";
import { getKiwixBookName, getKiwixUrl } from "../services/kiwix-url.js";

const app = new Hono();

const MODE_LABELS: Record<AutoUpdateMode, string> = {
  off: "No",
  keep: "Yes, and keep the old version",
  replace: "Yes, and delete the old version",
};

function ZimItem({
  zim,
  kiwixServeUrl,
  autoUpdate,
}: {
  zim: LocalZimWithCatalog;
  kiwixServeUrl: string;
  autoUpdate: AutoUpdateMode;
}) {
  const book = zim.catalogInfo;
  const title = book?.title ?? zim.fileName;
  const variant = variantLabel(zim.fileName);
  const { release } = parseZimName(zim.fileName);
  // Without a release in the name, there is no way to tell what is newer, and
  // only books in the current catalog get new releases
  const canUpdate = book?.syncedAt && !zim.isOldRelease && release;
  const hasUpdate = zim.hasUpdate && !zim.isOldRelease && book;
  const contentName = getKiwixBookName(zim.fileName);

  return (
    <li class="item" id={`zim-${zim.id}`}>
      {book?.hasIcon ? (
        <img src={`/browse/icon/${book.id}`} alt="" loading="lazy" />
      ) : (
        <div class="no-icon">
          <Icon name="book" size={22} />
        </div>
      )}
      <div>
        <h3>{title}</h3>
        {book?.description && <p class="description">{book.description}</p>}
        <div class="facts">
          {zim.isOldRelease && <span class="tag">Old version</span>}
          {hasUpdate && <span class="tag warn">Update available</span>}
          <span>{formatBytes(zim.fileSize ?? 0)}</span>
          {variant && <span>{variant}</span>}
          {book?.language && (
            <span>{book.language.split(",").map(languageName).join(", ")}</span>
          )}
          {book?.articleCount ? (
            <span>{formatCount(book.articleCount)} articles</span>
          ) : null}
          {release && <span>{formatMonth(release)}</span>}
          {book && isLinkedBook(book) && <span>From {book.publisher}</span>}
        </div>
        {canUpdate && (
          <label class="small inline auto-update">
            Update automatically
            <select
              id={`mode-${zim.id}`}
              name="mode"
              hx-post={`/library/${zim.id}/auto-update`}
              hx-trigger="change"
            >
              {AUTO_UPDATE_MODES.map((mode) => (
                <option value={mode} selected={mode === autoUpdate}>
                  {MODE_LABELS[mode]}
                </option>
              ))}
            </select>
          </label>
        )}
        {book && (
          <details class="small file-details">
            <summary class="muted">File name</summary>
            <p class="file-name">{zim.fileName}</p>
          </details>
        )}
      </div>
      <div class="actions row">
        <a
          class="button soft"
          aria-label={`Read ${title}`}
          href={`${kiwixServeUrl}/viewer#${encodeURIComponent(contentName)}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon name="book" />
          Read
        </a>
        {hasUpdate && (
          <button
            id={`update-${zim.id}`}
            class="button update"
            aria-label={`Update ${formatBytes((book.size ?? 0) * 1024)}: ${title}`}
            hx-post={`/library/${zim.id}/update`}
            hx-confirm={`Download the latest version of ${title} (${formatBytes((book.size ?? 0) * 1024)})? The current file is ${autoUpdate === "replace" ? "deleted afterwards" : "kept until you delete it"}.`}
            data-confirm-label="Download"
          >
            <Icon name="download" />
            Update{" "}
            <span class="size">{formatBytes((book.size ?? 0) * 1024)}</span>
          </button>
        )}
        <button
          class="button danger"
          aria-label={`Delete ${title}`}
          hx-delete={`/library/${zim.id}`}
          hx-confirm={`Delete ${[title, variant?.toLowerCase(), release && formatMonth(release)].filter(Boolean).join(", ")}? You would have to download it again to read it.`}
          data-confirm-label="Delete"
        >
          <Icon name="trash" />
          Delete
        </button>
      </div>
    </li>
  );
}

/** Everything that changes with the library. Every action re-renders all of it. */
function LibraryView({ host }: { host: string | undefined }) {
  const zims = getLocalLibrary();
  const kiwixServeUrl = getKiwixUrl(host);
  const autoUpdates = getAutoUpdateModes();
  const totalSize = zims.reduce((sum, zim) => sum + (zim.fileSize ?? 0), 0);
  const updateCount = zims.filter(
    (zim) => zim.hasUpdate && !zim.isOldRelease
  ).length;

  return (
    <div id="library" hx-target="#library" hx-swap="outerHTML">
      <div class="page-head">
        <div>
          <h1>My library</h1>
          <p>
            {zims.length > 0
              ? `${zims.length === 1 ? "1 book" : `${zims.length} books`}, ${formatBytes(totalSize)}`
              : "Everything you have downloaded, ready to read without internet"}
            {updateCount > 0 &&
              `. ${updateCount} ${updateCount === 1 ? "has an update" : "have updates"}.`}
          </p>
        </div>
        <div class="buttons">
          <button
            id="rescan"
            class="button"
            hx-post="/library/scan"
            hx-disabled-elt="this"
            title={`Looks for files you added to or removed from ${getSetting("downloadFolder")} yourself`}
          >
            <Icon name="refresh" />
            Look for new files
          </button>
          <a
            class="button"
            href={kiwixServeUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="external" />
            Open all in the reader
          </a>
        </div>
      </div>

      {zims.length === 0 ? (
        <div class="empty">
          <h2>Your library is empty</h2>
          <p>
            Books show up here when their download is finished. If you copied
            files to the folder yourself, click Look for new files.
          </p>
          <div class="buttons">
            <a class="button primary" href="/browse">
              Find something to read
            </a>
          </div>
        </div>
      ) : (
        <>
          <h2 class="visually-hidden">Files</h2>
          <ul class="list">
            {zims.map((zim) => (
              <ZimItem
                zim={zim}
                kiwixServeUrl={kiwixServeUrl}
                autoUpdate={
                  autoUpdates.get(parseZimName(zim.fileName).series) ?? "off"
                }
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

app.get("/", (c) =>
  c.html(
    <Layout title="My library" activeNav="library">
      <LibraryView host={c.req.header("host")} />
    </Layout>
  )
);

app.post("/scan", async (c) => {
  await scanLibrary();
  return c.html(<LibraryView host={c.req.header("host")} />);
});

app.post("/:id/update", async (c) => {
  const zim = getLocalZim(Number(c.req.param("id")));
  if (!zim?.bookId) {
    return c.text("ZIM file not found or has no catalog match", 404);
  }
  await startDownload(zim.bookId);
  c.header("HX-Redirect", "/downloads");
  return c.body(null, 204);
});

app.post("/:id/auto-update", async (c) => {
  const zim = getLocalZim(Number(c.req.param("id")));
  const { mode } = await c.req.parseBody();
  if (!zim) return c.text("ZIM file not found", 404);
  if (!AUTO_UPDATE_MODES.includes(mode as AutoUpdateMode)) {
    return c.text("Unknown update mode", 400);
  }
  setAutoUpdateMode(parseZimName(zim.fileName).series, mode as AutoUpdateMode);
  return c.html(<LibraryView host={c.req.header("host")} />);
});

app.delete("/:id", async (c) => {
  const zim = getLocalZim(Number(c.req.param("id")));
  if (zim) await deleteLocalZim(zim);
  return c.html(<LibraryView host={c.req.header("host")} />);
});

export default app;
