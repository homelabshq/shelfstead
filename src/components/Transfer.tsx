import type { DownloadView } from "../services/downloader.js";
import { formatBytes } from "../services/disk.js";
import { formatDuration } from "./format.js";

function activity(download: DownloadView): string {
  if (download.status === "queued") {
    const wait = (download.retryAt?.getTime() ?? 0) - Date.now();
    if (!download.retryAt) return "Waiting to start";
    return wait > 0
      ? `Interrupted, trying again in ${formatDuration(wait / 1000)}`
      : "Trying again soon";
  }
  if (download.status === "paused") return "Paused";
  if (download.isTestingMirrors) return "Looking for the fastest source";
  if (download.isChecking) return "Checking the file";
  return download.bytesPerSecond === null ? "Connecting" : "Downloading";
}

/** Progress of an unfinished download with its speed and the time left */
export function Transfer({
  download,
  detailed,
}: {
  download: DownloadView;
  /** Also show the size while the speed is known */
  detailed?: boolean;
}) {
  const { percentage, bytesPerSecond, secondsLeft, status } = download;
  const label = activity(download);
  const amount = `${formatBytes(download.bytesDownloaded ?? 0)} of ${formatBytes(download.totalBytes ?? 0)}`;
  const isPaused = status === "paused" || status === "queued";

  return (
    <div class="transfer">
      <div class="transfer-line">
        <strong>{label}</strong>
        <span>{percentage.toFixed(percentage < 10 ? 1 : 0)}%</span>
      </div>
      <progress
        class={isPaused ? "paused" : undefined}
        max="100"
        value={percentage}
        aria-label={`${download.title}: ${label}`}
      ></progress>
      <div class="transfer-line muted">
        {bytesPerSecond !== null && !download.isChecking ? (
          <>
            <span>
              <span class="speed">{formatBytes(bytesPerSecond)}/s</span>
              {detailed && ` · ${amount}`}
            </span>
            {secondsLeft !== null && (
              <span>{formatDuration(secondsLeft)} left</span>
            )}
          </>
        ) : (
          <span>{amount}</span>
        )}
      </div>
      {detailed && download.mirrors.length > 0 && !download.isTestingMirrors && (
        <div class="muted mirrors">From {download.mirrors.join(", ")}</div>
      )}
    </div>
  );
}
