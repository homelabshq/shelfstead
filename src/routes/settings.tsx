import { Hono } from "hono";
import cron from "node-cron";
import { access, constants, mkdir } from "fs/promises";
import { isAbsolute } from "path";
import { Layout } from "../components/Layout.js";
import {
  getAllSettings,
  saveSettings,
  type AppSettings,
} from "../services/settings.js";
import { getCatalogStats } from "../services/catalog.js";
import { processQueue } from "../services/downloader.js";
import { scanLibrary } from "../services/library.js";
import { refreshCatalog, scheduleCatalogSync } from "../services/scheduler.js";
import { applySpeedLimit } from "../services/aria2.js";
import { isValidTime } from "../services/download-hours.js";
import { sendNotification } from "../services/notify.js";
import { getDiskSpace, formatBytes } from "../services/disk.js";

const app = new Hono();

async function SettingsPage({
  settings,
  error,
}: {
  settings: AppSettings;
  error?: string;
}) {
  const catalogStats = getCatalogStats();
  const diskInfo = await getDiskSpace(getAllSettings().downloadFolder).catch(
    () => null
  );

  return (
    <Layout title="Settings - ZIM Library" activeNav="settings">
      <h1>Settings</h1>
      <p class="text-muted mb-4">Configure your ZIM Library Manager.</p>

      {error && <div class="alert alert-danger">{error}</div>}

      <div class="row">
        <div class="col-md-8">
          <div class="card mb-4">
            <div class="card-header">
              <h5 class="mb-0">General Settings</h5>
            </div>
            <div class="card-body">
              <form method="post" action="/settings">
                <div class="mb-3">
                  <label for="downloadFolder" class="form-label">
                    Download Folder
                  </label>
                  <input
                    type="text"
                    class="form-control"
                    id="downloadFolder"
                    name="downloadFolder"
                    value={settings.downloadFolder}
                  />
                  <div class="form-text">
                    Where ZIM files will be downloaded to.
                  </div>
                </div>

                <div class="mb-3">
                  <label for="kiwixServeUrl" class="form-label">
                    Kiwix-Serve URL
                  </label>
                  <input
                    type="text"
                    class="form-control"
                    id="kiwixServeUrl"
                    name="kiwixServeUrl"
                    value={settings.kiwixServeUrl}
                    placeholder="Automatic"
                  />
                  <div class="form-text">
                    Leave empty to use the address you open this app with. Only
                    needed if kiwix-serve has its own address (e.g.,
                    https://kiwix.example.com).
                  </div>
                </div>

                <div class="mb-3">
                  <label for="maxConcurrentDownloads" class="form-label">
                    Simultaneous Downloads
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="10"
                    class="form-control"
                    id="maxConcurrentDownloads"
                    name="maxConcurrentDownloads"
                    value={settings.maxConcurrentDownloads}
                  />
                  <div class="form-text">
                    Further downloads wait in the queue.
                  </div>
                </div>

                <div class="mb-3">
                  <label for="speedLimit" class="form-label">
                    Speed Limit (MB/s)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    class="form-control"
                    id="speedLimit"
                    name="speedLimit"
                    value={settings.speedLimit}
                  />
                  <div class="form-text">
                    For all downloads together. 0 means no limit.
                  </div>
                </div>

                <div class="mb-3">
                  <label for="downloadFrom" class="form-label">
                    Download Hours
                  </label>
                  <div class="d-flex align-items-center gap-2">
                    <input
                      type="time"
                      class="form-control w-auto"
                      id="downloadFrom"
                      name="downloadFrom"
                      value={settings.downloadFrom}
                    />
                    <span>to</span>
                    <input
                      type="time"
                      class="form-control w-auto"
                      name="downloadTo"
                      aria-label="Download hours end"
                      value={settings.downloadTo}
                    />
                  </div>
                  <div class="form-text">
                    Outside these hours, downloads wait and continue later.
                    Leave both empty to download at any time. The server's time
                    is now {new Date().toTimeString().slice(0, 5)}.
                  </div>
                </div>

                <div class="mb-3">
                  <label for="notifyUrl" class="form-label">
                    Notifications
                  </label>
                  <input
                    type="text"
                    class="form-control"
                    id="notifyUrl"
                    name="notifyUrl"
                    value={settings.notifyUrl}
                    placeholder="Off"
                  />
                  <div class="form-text">
                    Address of an <a href="https://ntfy.sh">ntfy</a> topic
                    (e.g., https://ntfy.sh/my-secret-topic) to be told when a
                    download finishes or fails.
                    {settings.notifyUrl && !error && (
                      <>
                        {" "}
                        <a
                          href="#"
                          hx-post="/settings/test-notification"
                          hx-target="#notification-result"
                        >
                          Send a test
                        </a>{" "}
                        <span id="notification-result"></span>
                      </>
                    )}
                  </div>
                </div>

                <div class="mb-3">
                  <label for="catalogSyncInterval" class="form-label">
                    Catalog Sync Schedule
                  </label>
                  <input
                    type="text"
                    class="form-control"
                    id="catalogSyncInterval"
                    name="catalogSyncInterval"
                    value={settings.catalogSyncInterval}
                  />
                  <div class="form-text">
                    Cron expression in the server's time zone (e.g., 0 0 * * *
                    for every day at midnight). Also checks your library for
                    updates and starts automatic ones.
                  </div>
                </div>

                <button type="submit" class="btn btn-primary">
                  Save Settings
                </button>
              </form>
            </div>
          </div>

          <div class="card mb-4">
            <div class="card-header">
              <h5 class="mb-0">Catalog Sync</h5>
            </div>
            <div class="card-body">
              <p>
                <strong>Total books in catalog:</strong>{" "}
                {catalogStats.totalBooks.toLocaleString()}
              </p>
              <p>
                <strong>Last synced:</strong>{" "}
                {catalogStats.lastSync
                  ? catalogStats.lastSync.toLocaleString()
                  : "Never"}
              </p>

              <form method="post" action="/settings/sync">
                <button
                  type="submit"
                  class="btn btn-secondary"
                  hx-post="/settings/sync"
                  hx-swap="innerHTML"
                  hx-target="#sync-result"
                  hx-indicator="#sync-spinner"
                  hx-disabled-elt="this"
                >
                  <span
                    id="sync-spinner"
                    class="spinner-border spinner-border-sm htmx-indicator me-2"
                  ></span>
                  Sync Catalog Now
                </button>
              </form>

              <div id="sync-result" class="mt-3"></div>

              <div class="alert alert-info mt-3 mb-0">
                <small>
                  The catalog is ~20 MB and contains thousands of ZIM files
                  available from Kiwix.
                </small>
              </div>
            </div>
          </div>
        </div>

        <div class="col-md-4">
          <div class="card">
            <div class="card-header">
              <h5 class="mb-0">Disk Space</h5>
            </div>
            <div class="card-body">
              {diskInfo ? (
                <>
                  <div class="mb-3">
                    <div class="d-flex justify-content-between mb-1">
                      <span>Used</span>
                      <span>{diskInfo.percentUsed}%</span>
                    </div>
                    <div class="progress">
                      <div
                        class={`progress-bar ${diskInfo.percentUsed > 90 ? "bg-danger" : diskInfo.percentUsed > 70 ? "bg-warning" : "bg-success"}`}
                        style={`width: ${diskInfo.percentUsed}%`}
                      ></div>
                    </div>
                  </div>
                  <p class="mb-1">
                    <strong>Available:</strong> {formatBytes(diskInfo.available)}
                  </p>
                  <p class="mb-1">
                    <strong>Used:</strong> {formatBytes(diskInfo.used)}
                  </p>
                  <p class="mb-0">
                    <strong>Total:</strong> {formatBytes(diskInfo.total)}
                  </p>
                </>
              ) : (
                <p class="text-muted mb-0">
                  Save settings to see disk space info.
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
}

/** Returns what is wrong with the settings, or null if they can be saved */
async function validate(settings: AppSettings): Promise<string | null> {
  const { downloadFolder, kiwixServeUrl } = settings;

  if (!isAbsolute(downloadFolder)) {
    return "The download folder has to be an absolute path.";
  }
  try {
    await mkdir(downloadFolder, { recursive: true });
    await access(downloadFolder, constants.W_OK);
  } catch (err) {
    return `The download folder is not writable: ${(err as Error).message}`;
  }

  if (
    kiwixServeUrl &&
    (!/^https?:\/\//.test(kiwixServeUrl) || !URL.canParse(kiwixServeUrl))
  ) {
    return "The Kiwix-Serve URL has to start with http:// or https://.";
  }

  const parallel = Number(settings.maxConcurrentDownloads);
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 10) {
    return "Simultaneous downloads has to be a number from 1 to 10.";
  }

  if (!(Number(settings.speedLimit) >= 0 && Number(settings.speedLimit) <= 10000)) {
    return "The speed limit has to be a number, or 0 for no limit.";
  }

  const { downloadFrom, downloadTo, notifyUrl } = settings;
  if (
    (downloadFrom || downloadTo) &&
    !(isValidTime(downloadFrom) && isValidTime(downloadTo))
  ) {
    return "Download hours need both a start and an end time, or neither.";
  }

  if (
    notifyUrl &&
    (!/^https?:\/\//.test(notifyUrl) || !URL.canParse(notifyUrl))
  ) {
    return "The notification address has to start with http:// or https://.";
  }

  if (!cron.validate(settings.catalogSyncInterval)) {
    return "The catalog sync schedule is not a valid cron expression.";
  }

  return null;
}

app.get("/", (c) => c.html(<SettingsPage settings={getAllSettings()} />));

app.post("/", async (c) => {
  const body = await c.req.parseBody();
  const settings = getAllSettings();
  for (const key of Object.keys(settings) as (keyof AppSettings)[]) {
    const value = body[key];
    if (typeof value === "string") settings[key] = value.trim();
  }
  settings.kiwixServeUrl = settings.kiwixServeUrl.replace(/\/+$/, "");

  const error = await validate(settings);
  if (error) {
    return c.html(<SettingsPage settings={settings} error={error} />, 400);
  }

  saveSettings(settings);
  scheduleCatalogSync();
  await applySpeedLimit();
  processQueue();
  await scanLibrary();

  return c.redirect("/settings");
});

app.post("/test-notification", async (c) => {
  try {
    await sendNotification("ZIM Library Manager", "Notifications are working.");
    return c.html(<span class="text-success">Sent.</span>);
  } catch (err) {
    return c.html(
      <span class="text-danger">Failed: {(err as Error).message}</span>
    );
  }
});

app.post("/sync", async (c) => {
  try {
    const count = await refreshCatalog();
    return c.html(
      <div class="alert alert-success">
        Successfully synced {count.toLocaleString()} books from Kiwix catalog!
      </div>
    );
  } catch (err) {
    return c.html(
      <div class="alert alert-danger">
        Failed to sync catalog: {(err as Error).message}
      </div>
    );
  }
});

export default app;
