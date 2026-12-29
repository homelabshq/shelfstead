import { Hono } from "hono";
import { DownloadCount, Layout } from "../components/Layout.js";
import { formatDateTime, formatDuration } from "../components/format.js";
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
import { variantLabel } from "../services/zim-name.js";

const app = new Hono();

const isRunning = ({ status }: DownloadView) =>
  status === "downloading" || status === "queued";
const isUnfinished = (download: DownloadView) =>
  isRunning(download) || download.status === "paused";

function Status({ download }: { download: DownloadView }) {
  switch (download.status) {
    case "downloading":
      return <span class="tag good">Downloading</span>;
    case "queued":
      return <span class="tag">Waiting to start</span>;
    case "paused":
      return <span class="tag warn">Paused</span>;
    case "completed":
      return <span class="tag good">In your library</span>;
    case "failed":
      return download.error === CANCELLED ? (
        <span class="tag">Cancelled</span>
      ) : (
        <span class="tag error">Failed</span>
      );
  }
}

function DownloadItem({ download }: { download: DownloadView }) {
  const { id, status, title } = download;
  const variant = variantLabel(
    (download.filePath ?? "").replace(/\.part$/, "")
  );

  return (
    <li class="item download">
      <div>
        <h3>{title}</h3>
        <div class="facts">
          <Status download={download} />
          {variant && <span>{variant}</span>}
          {status === "completed" && (
            <>
              <span>{formatBytes(download.bytesDownloaded ?? 0)}</span>
              {download.completedAt && (
                <span>{formatDateTime(download.completedAt)}</span>
              )}
            </>
          )}
        </div>

        {isUnfinished(download) && (
          <div class="transfer">
            <progress
              class={status === "paused" ? "paused" : undefined}
              max="100"
              value={download.percentage}
              aria-label={`Progress of ${title}`}
            ></progress>
            <div class="status-line muted">
              <span>
                {download.percentage.toFixed(1)}% of{" "}
                {formatBytes(download.totalBytes ?? 0)}
              </span>
              {download.bytesPerSecond !== null && (
                <span>
                  {formatBytes(download.bytesPerSecond)}/s
                  {download.secondsLeft !== null &&
                    `, ${formatDuration(download.secondsLeft)} left`}
                </span>
              )}
            </div>
          </div>
        )}

        {status === "failed" &&
          download.error &&
          download.error !== CANCELLED && (
            <p class="small error-text">{download.error}</p>
          )}
      </div>
      <div class="buttons">
        {isRunning(download) && (
          <button class="button" hx-post={`/downloads/${id}/pause`}>
            Pause
          </button>
        )}
        {(status === "paused" || status === "failed") && (
          <button class="button primary" hx-post={`/downloads/${id}/resume`}>
            {status === "paused" ? "Resume" : "Try again"}
          </button>
        )}
        {isUnfinished(download) ? (
          <button
            class="button danger"
            hx-post={`/downloads/${id}/cancel`}
            hx-confirm={`Cancel the download of ${title}? What has been downloaded so far is deleted.`}
            data-confirm-label="Cancel download"
          >
            Cancel
          </button>
        ) : (
          <button
            class="button"
            hx-delete={`/downloads/${id}`}
            hx-confirm={
              status === "completed"
                ? `Remove ${title} from this list? The file stays in your library.`
                : `Remove ${title} from this list? What has been downloaded so far is deleted.`
            }
            data-confirm-label="Remove"
          >
            Remove
          </button>
        )}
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
  const hours = getDownloadHours();

  return (
    <>
      <div
        id="download-list"
        hx-get="/downloads/list"
        hx-trigger={isActive ? "every 2s" : "none"}
        hx-target="#download-list"
        hx-swap="outerHTML"
      >
        {isActive && hours && !isDownloadTime() && (
          <p class="notice">
            Downloads run from {hours.from} to {hours.to}. You can change this in
            the <a href="/settings">settings</a>.
          </p>
        )}
        {sections.length === 0 && (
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
            <h2>{title}</h2>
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
