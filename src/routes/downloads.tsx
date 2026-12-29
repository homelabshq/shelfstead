import { Hono } from "hono";
import { Layout } from "../components/Layout.js";
import {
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

const app = new Hono();

const STATUS_COLORS: Record<DownloadView["status"], string> = {
  downloading: "primary",
  paused: "warning",
  completed: "success",
  failed: "danger",
  queued: "secondary",
};

function formatDuration(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

function DownloadCard({ download }: { download: DownloadView }) {
  const { id, status } = download;
  const isActive = status === "downloading" || status === "queued";
  const isUnfinished = isActive || status === "paused";

  return (
    <div class="card mb-3">
      <div class="card-body">
        <div class="d-flex justify-content-between align-items-start mb-2">
          <div>
            <h5 class="card-title mb-1">{download.title}</h5>
            <span class={`badge bg-${STATUS_COLORS[status]}`}>{status}</span>
          </div>
          <div class="btn-group btn-group-sm">
            {isActive && (
              <button
                class="btn btn-outline-warning"
                hx-post={`/downloads/${id}/pause`}
              >
                Pause
              </button>
            )}
            {(status === "paused" || status === "failed") && (
              <button
                class="btn btn-outline-success"
                hx-post={`/downloads/${id}/resume`}
              >
                {status === "paused" ? "Resume" : "Retry"}
              </button>
            )}
            {isUnfinished ? (
              <button
                class="btn btn-outline-danger"
                hx-post={`/downloads/${id}/cancel`}
                hx-confirm="Cancel this download and delete the partial file?"
              >
                Cancel
              </button>
            ) : (
              <button
                class="btn btn-outline-light"
                hx-delete={`/downloads/${id}`}
                hx-confirm={
                  status === "completed"
                    ? "Remove from list? The file stays in your library."
                    : "Remove from list and delete the partial file?"
                }
              >
                Remove
              </button>
            )}
          </div>
        </div>

        {isUnfinished && (
          <div>
            <div class="d-flex justify-content-between mb-1">
              <small>
                {formatBytes(download.bytesDownloaded ?? 0)} /{" "}
                {formatBytes(download.totalBytes ?? 0)}
                {download.bytesPerSecond !== null && (
                  <span class="text-muted ms-2">
                    {formatBytes(download.bytesPerSecond)}/s
                    {download.secondsLeft !== null &&
                      `, ${formatDuration(download.secondsLeft)} left`}
                  </span>
                )}
              </small>
              <small>{download.percentage.toFixed(1)}%</small>
            </div>
            <div class="progress" style="height: 20px;">
              <div
                class={`progress-bar ${isActive ? "progress-bar-striped progress-bar-animated" : "bg-warning"}`}
                style={`width: ${download.percentage}%`}
              >
                {download.percentage.toFixed(0)}%
              </div>
            </div>
          </div>
        )}

        {status === "failed" && download.error && (
          <div class="alert alert-danger mt-2 mb-0 py-2">
            <small>{download.error}</small>
          </div>
        )}

        {status === "completed" && (
          <div class="text-muted mt-2">
            <small>
              {formatBytes(download.bytesDownloaded ?? 0)}, completed{" "}
              {download.completedAt?.toLocaleString() ?? "at an unknown time"}
            </small>
          </div>
        )}
      </div>
    </div>
  );
}

/** Polls only while something is running. Every action re-renders the whole list. */
function DownloadList() {
  const downloads = getDownloads();
  const isActive = downloads.some(
    (d) => d.status === "downloading" || d.status === "queued"
  );

  const hours = getDownloadHours();

  return (
    <div
      id="download-list"
      hx-get="/downloads/list"
      hx-trigger={isActive ? "every 2s" : "none"}
      hx-target="#download-list"
      hx-swap="outerHTML"
    >
      {isActive && hours && !isDownloadTime() && (
        <div class="alert alert-info">
          Downloads run from {hours.from} to {hours.to}. You can change this in
          the <a href="/settings">settings</a>.
        </div>
      )}
      {downloads.length === 0 ? (
        <div class="alert alert-secondary">
          No downloads. <a href="/browse">Browse the catalog</a> to start
          downloading.
        </div>
      ) : (
        downloads.map((download) => <DownloadCard download={download} />)
      )}
    </div>
  );
}

app.get("/", async (c) => {
  const diskInfo = await getDiskSpace(getSetting("downloadFolder")).catch(
    () => null
  );

  return c.html(
    <Layout title="Downloads - ZIM Library" activeNav="downloads">
      <div class="d-flex justify-content-between align-items-center mb-4">
        <div>
          <h1 class="mb-0">Downloads</h1>
          <p class="text-muted mb-0">Monitor and manage your downloads.</p>
        </div>
        {diskInfo && (
          <div class="text-end">
            <div class="small text-muted">Available Space</div>
            <div class="h5 mb-0">{formatBytes(diskInfo.available)}</div>
          </div>
        )}
      </div>

      <DownloadList />
    </Layout>
  );
});

app.get("/list", (c) => c.html(<DownloadList />));

app.post("/:id/pause", (c) => {
  pauseDownload(Number(c.req.param("id")));
  return c.html(<DownloadList />);
});

app.post("/:id/resume", async (c) => {
  await resumeDownload(Number(c.req.param("id")));
  return c.html(<DownloadList />);
});

app.post("/:id/cancel", async (c) => {
  await cancelDownload(Number(c.req.param("id")));
  return c.html(<DownloadList />);
});

app.delete("/:id", async (c) => {
  await deleteDownload(Number(c.req.param("id")));
  return c.html(<DownloadList />);
});

export default app;
