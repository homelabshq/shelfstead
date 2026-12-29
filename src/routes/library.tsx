import { Hono } from "hono";
import { Layout } from "../components/Layout.js";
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
import { startDownload } from "../services/downloader.js";
import { languageName } from "../services/languages.js";
import { parseZimName, variantLabel } from "../services/zim-name.js";
import { formatBytes } from "../services/disk.js";
import { getSetting } from "../services/settings.js";
import { getKiwixUrl } from "../services/kiwix-url.js";

const app = new Hono();

const MODE_LABELS: Record<AutoUpdateMode, string> = {
  off: "Off",
  keep: "On, keep old version",
  replace: "On, delete old version",
};

function ZimCard({
  zim,
  kiwixServeUrl,
  autoUpdate,
}: {
  zim: LocalZimWithCatalog;
  kiwixServeUrl: string;
  autoUpdate: AutoUpdateMode;
}) {
  const book = zim.catalogInfo;
  const variant = variantLabel(zim.fileName);
  // Without a release in the name, there is no way to tell what is newer
  const canUpdate =
    book && !zim.isOldRelease && parseZimName(zim.fileName).release;
  const contentName = zim.fileName.replace(/\.zim$/i, "");

  return (
    <div class="card mb-3" id={`zim-${zim.id}`}>
      <div class="card-body">
        <div class="d-flex justify-content-between align-items-start">
          <div class="d-flex align-items-start">
            {book?.hasIcon ? (
              <img
                src={`/browse/icon/${book.id}`}
                alt=""
                loading="lazy"
                class="me-3"
                width="48"
                height="48"
              />
            ) : null}
            <div>
              <h5 class="card-title mb-1">
                {book?.title ?? zim.fileName}
                {zim.isOldRelease ? (
                  <span class="badge bg-secondary ms-2">Old Version</span>
                ) : (
                  zim.hasUpdate && (
                    <span class="badge bg-warning text-dark ms-2">
                      Update Available
                    </span>
                  )
                )}
              </h5>
              <p class="text-muted mb-1 small">
                {book?.description || "No description available"}
              </p>
              <p class="text-muted mb-1 small">{zim.fileName}</p>
              <div class="small">
                <span class="text-muted me-3">
                  Size: {formatBytes(zim.fileSize ?? 0)}
                </span>
                {book?.language && (
                  <span class="badge bg-secondary me-2">
                    {book.language.split(",").map(languageName).join(", ")}
                  </span>
                )}
                {variant ? (
                  <span class="badge bg-success me-2">{variant}</span>
                ) : (
                  book?.hasPictures && (
                    <span class="badge bg-success me-2">pics</span>
                  )
                )}
                {book?.hasVideos && (
                  <span class="badge bg-success me-2">vids</span>
                )}
                {book?.articleCount ? (
                  <span class="text-muted">
                    {book.articleCount.toLocaleString()} articles
                  </span>
                ) : null}
              </div>
              {canUpdate && (
                <label class="small d-flex align-items-center gap-2 mt-2">
                  <span class="text-nowrap">Automatic updates:</span>
                  <select
                    class="form-select form-select-sm w-auto"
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
            </div>
          </div>
          <div class="btn-group btn-group-sm">
            <a
              href={`${kiwixServeUrl}/viewer#${encodeURIComponent(contentName)}`}
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-outline-info"
              title="Open in Kiwix-Serve"
            >
              View
            </a>
            {zim.hasUpdate && !zim.isOldRelease && book && (
              <button
                class="btn btn-outline-info"
                hx-post={`/library/${zim.id}/update`}
                hx-confirm={`Download the latest version of ${book.title} (${formatBytes((book.size ?? 0) * 1024)})? The current file is ${autoUpdate === "replace" ? "deleted afterwards" : "kept until you delete it"}.`}
              >
                Update
              </button>
            )}
            <button
              class="btn btn-outline-danger"
              hx-delete={`/library/${zim.id}`}
              hx-confirm={`Delete ${zim.fileName}? This cannot be undone.`}
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    </div>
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
      <div class="d-flex justify-content-between align-items-center mb-4">
        <div>
          <h1 class="mb-0">My Library</h1>
          <p class="text-muted mb-0">
            {zims.length} ZIM file{zims.length !== 1 ? "s" : ""} in your library
            {updateCount > 0 && (
              <span class="badge bg-info ms-2">
                {updateCount} update{updateCount !== 1 ? "s" : ""} available
              </span>
            )}
          </p>
        </div>
        {totalSize > 0 && (
          <div class="text-end">
            <div class="small text-muted">Library Size</div>
            <div class="h5 mb-0">{formatBytes(totalSize)}</div>
          </div>
        )}
      </div>

      <div class="mb-3">
        <button class="btn btn-outline-light btn-sm" hx-post="/library/scan">
          Rescan Library
        </button>
      </div>

      <div class="card mb-4">
        <div class="card-header">
          <div class="small mb-0">
            <strong>Download Folder:</strong> {getSetting("downloadFolder")}
          </div>
          <div class="small mb-0">
            <strong>Kiwix-Serve URL:</strong>{" "}
            <a href={kiwixServeUrl} target="_blank" rel="noopener noreferrer">
              {kiwixServeUrl}
            </a>
          </div>
        </div>
      </div>

      {zims.length === 0 ? (
        <div class="alert alert-secondary">
          No ZIM files found. <a href="/browse">Browse the catalog</a> to
          download some content.
        </div>
      ) : (
        zims.map((zim) => (
          <ZimCard
            zim={zim}
            kiwixServeUrl={kiwixServeUrl}
            autoUpdate={
              autoUpdates.get(parseZimName(zim.fileName).series) ?? "off"
            }
          />
        ))
      )}
    </div>
  );
}

app.get("/", (c) =>
  c.html(
    <Layout title="Library - ZIM Library" activeNav="library">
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
