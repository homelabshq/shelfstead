import { Hono } from "hono";
import { DownloadCount, Layout } from "../components/Layout.js";
import { Icon } from "../components/Icon.js";
import { Transfer } from "../components/Transfer.js";
import { formatDateTime } from "../components/format.js";
import {
  CANCELLED,
  getDownloads,
  pauseDownload,
  resumeDownload,
  cancelDownload,
  deleteDownload,
  type DownloadView,
} from "../services/downloader.js";
import { formatBytes, getDiskSpace } from "../services/disk.js";
import { getDownloadHours, isDownloadTime } from "../services/download-hours.js";
import { getSetting } from "../services/settings.js";
import {
  getWebsites,
  removeWebsite,
  retryWebsite,
} from "../services/zimit.js";
import type { Website } from "../db/index.js";
import { variantLabel } from "../services/zim-name.js";

const app = new Hono();

const isRunning = ({ status }: DownloadView) =>
  status === "downloading" || status === "queued";
const isUnfinished = (download: DownloadView) =>
  isRunning(download) || download.status === "paused";

function BookIcon({ download }: { download: DownloadView }) {
  return download.hasIcon ? (
    <img src={`/browse/icon/${download.bookId}`} alt="" loading="lazy" />
  ) : (
    <div class="no-icon">
      <Icon name="book" size={22} />
    </div>
  );
}

/** How a download that isn't running any more has ended */
function Outcome({ download }: { download: DownloadView }) {
  const { status, error } = download;
  if (status === "completed") {
    return (
      <span class="tag good">
        <Icon name="check" size={14} />
        In your library
      </span>
    );
  }
  return error === CANCELLED ? (
    <span class="tag">Cancelled</span>
  ) : (
    <span class="tag error">Failed</span>
  );
}

function DownloadItem({ download }: { download: DownloadView }) {
  const { id, status, title, error } = download;
  const variant = variantLabel(
    (download.filePath ?? "").replace(/\.part$/, "")
  );
  const isOpen = isUnfinished(download);

  return (
    <li class="item download">
      <BookIcon download={download} />
      <div>
        <h3>{title}</h3>
        <div class="facts">
          {!isOpen && <Outcome download={download} />}
          {variant && <span>{variant}</span>}
          {status === "completed" && (
            <span>{formatBytes(download.totalBytes ?? 0)}</span>
          )}
          {status === "completed" && download.completedAt && (
            <span>{formatDateTime(download.completedAt)}</span>
          )}
        </div>
        {isOpen && <Transfer download={download} detailed />}
        {status === "failed" && error && error !== CANCELLED && (
          <p class="small error-text">{error}</p>
        )}
      </div>
      <div class="buttons">
        {isRunning(download) && (
          <button
            id={`run-${id}`}
            class="button"
            aria-label={`Pause ${title}`}
            hx-post={`/downloads/${id}/pause`}
          >
            <Icon name="pause" />
            Pause
          </button>
        )}
        {(status === "paused" || status === "failed") && (
          <button
            id={`run-${id}`}
            class="button soft"
            aria-label={`${status === "paused" ? "Resume" : "Try again"} ${title}`}
            hx-post={`/downloads/${id}/resume`}
          >
            <Icon name={status === "paused" ? "play" : "refresh"} />
            {status === "paused" ? "Resume" : "Try again"}
          </button>
        )}
        {isOpen ? (
          <button
            id={`end-${id}`}
            class="button danger"
            aria-label={`Cancel ${title}`}
            hx-post={`/downloads/${id}/cancel`}
            hx-confirm={`Cancel the download of ${title}? What has been downloaded so far is deleted.`}
            data-confirm-label="Cancel download"
          >
            <Icon name="close" />
            Cancel
          </button>
        ) : (
          <button
            id={`end-${id}`}
            class="button quiet"
            aria-label={`Remove ${title}`}
            hx-delete={`/downloads/${id}`}
            hx-confirm={
              status === "completed"
                ? `Remove ${title} from this list? The file stays in your library.`
                : undefined
            }
            data-confirm-label="Remove"
          >
            <Icon name="close" />
            Remove
          </button>
        )}
      </div>
    </li>
  );
}

/** A website Zimit is turning into a ZIM file */
function WebsiteItem({ website }: { website: Website }) {
  const { taskId, url, isRunning, progress, error } = website;
  return (
    <li class="item download">
      <div class="no-icon">
        <Icon name="globe" size={22} />
      </div>
      <div>
        <h3>{url.replace(/^https?:\/\/(www\.)?|\/$/g, "")}</h3>
        <div class="facts">
          {error ? (
            <span class="tag error">Failed</span>
          ) : isRunning ? (
            <span class="tag good">Zimit is saving it</span>
          ) : (
            <span class="tag">Waiting for Zimit</span>
          )}
          <span>Requested {formatDateTime(website.createdAt)}</span>
        </div>
        {error ? (
          <p class="small error-text">{error}</p>
        ) : (
          isRunning && (
            <div class="transfer">
              <progress
                max="100"
                value={progress}
                aria-label={`Progress of ${url}`}
              ></progress>
              <div class="transfer-line muted">{progress}%</div>
            </div>
          )
        )}
      </div>
      <div class="buttons">
        {error && (
          <button
            id={`retry-${taskId}`}
            class="button soft"
            hx-post={`/downloads/website/${taskId}/retry`}
            hx-disabled-elt="this"
          >
            <Icon name="refresh" />
            Check again
          </button>
        )}
        <button
          id={`end-${taskId}`}
          class={error ? "button quiet" : "button danger"}
          aria-label={`${error ? "Remove" : "Cancel"} ${url}`}
          hx-delete={`/downloads/website/${taskId}`}
          hx-confirm={
            error ? undefined : `Stop saving ${url}? Zimit's work is lost.`
          }
          data-confirm-label="Stop"
          hx-disabled-elt="this"
        >
          <Icon name="close" />
          {error ? "Remove" : "Cancel"}
        </button>
      </div>
    </li>
  );
}

/** Polls only while something is running. Every action re-renders the whole list. */
function DownloadList({ update }: { update?: boolean }) {
  const downloads = getDownloads();
  const sections = [
    { title: "In progress", items: downloads.filter(isUnfinished) },
    { title: "Earlier", items: downloads.filter((d) => !isUnfinished(d)) },
  ].filter(({ items }) => items.length > 0);
  const isActive = downloads.some(isRunning);
  const speed = downloads.reduce((sum, d) => sum + (d.bytesPerSecond ?? 0), 0);
  const websites = getWebsites();
  const isWaiting = websites.some((website) => !website.error);
  const hours = getDownloadHours();

  return (
    <>
      <div
        id="download-list"
        hx-get="/downloads/list"
        hx-trigger={isActive ? "every 2s" : isWaiting ? "every 10s" : "none"}
        hx-target="#download-list"
        hx-swap="outerHTML"
      >
        {isActive && hours && !isDownloadTime() && (
          <p class="notice">
            Downloads run from {hours.from} to {hours.to}. You can change this in
            the <a href="/settings">settings</a>.
          </p>
        )}
        {websites.length > 0 && (
          <section class="group">
            <div class="group-head">
              <h2>Websites</h2>
            </div>
            <ul class="list">
              {websites.map((website) => (
                <WebsiteItem website={website} />
              ))}
            </ul>
          </section>
        )}
        {sections.length === 0 && websites.length === 0 && (
          <div class="empty">
            <h2>No downloads yet</h2>
            <p>Books you download show up here with their progress.</p>
            <div class="buttons">
              <a class="button primary" href="/browse">
                Find something to download
              </a>
            </div>
          </div>
        )}
        {sections.map(({ title, items }) => (
          <section class="group">
            <div class="group-head">
              <h2>{title}</h2>
              {title === "In progress" && speed > 0 && (
                <span class="muted">{formatBytes(speed)}/s in total</span>
              )}
            </div>
            <ul class="list">
              {items.map((download) => (
                <DownloadItem download={download} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      {update && <DownloadCount outOfBand />}
    </>
  );
}

app.get("/", async (c) => {
  const disk = await getDiskSpace(getSetting("downloadFolder")).catch(
    () => null
  );

  return c.html(
    <Layout title="Downloads" activeNav="downloads">
      <div class="page-head">
        <h1>Downloads</h1>
        {disk && <p>{formatBytes(disk.available)} free on your disk</p>}
      </div>
      <DownloadList />
    </Layout>
  );
});

app.get("/list", (c) => c.html(<DownloadList update />));

app.post("/website/:taskId/retry", async (c) => {
  await retryWebsite(c.req.param("taskId"));
  return c.html(<DownloadList update />);
});

app.delete("/website/:taskId", async (c) => {
  await removeWebsite(c.req.param("taskId"));
  return c.html(<DownloadList update />);
});

app.post("/:id/pause", (c) => {
  pauseDownload(Number(c.req.param("id")));
  return c.html(<DownloadList update />);
});

app.post("/:id/resume", async (c) => {
  await resumeDownload(Number(c.req.param("id")));
  return c.html(<DownloadList update />);
});

app.post("/:id/cancel", async (c) => {
  await cancelDownload(Number(c.req.param("id")));
  return c.html(<DownloadList update />);
});

app.delete("/:id", async (c) => {
  await deleteDownload(Number(c.req.param("id")));
  return c.html(<DownloadList update />);
});

export default app;
