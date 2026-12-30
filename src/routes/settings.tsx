import { Hono } from "hono";
import cron from "node-cron";
import { access, constants, mkdir } from "fs/promises";
import { isAbsolute } from "path";
import { Layout } from "../components/Layout.js";
import { Icon } from "../components/Icon.js";
import { formatDateTime } from "../components/format.js";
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

const SCHEDULES: Record<string, string> = {
  "0 0 * * *": "Every night",
  "0 0 * * 0": "Every week, on Sunday night",
  "0 0 1 * *": "Every month, on the first",
};

function CatalogStatus() {
  const { totalBooks, lastSync } = getCatalogStats();
  return (
    <p id="catalog-status">
      {totalBooks.toLocaleString("en")} books and versions to choose from.{" "}
      {lastSync ? `Last checked ${formatDateTime(lastSync)}.` : "Not checked yet."}
    </p>
  );
}

async function SettingsPage({
  settings,
  error,
  saved,
}: {
  settings: AppSettings;
  error?: string;
  saved?: boolean;
}) {
  const disk = await getDiskSpace(getAllSettings().downloadFolder).catch(
    () => null
  );
  const isPreset = settings.catalogSyncInterval in SCHEDULES;

  return (
    <Layout title="Settings" activeNav="settings">
      <div class="settings">
        <div class="page-head">
          <h1>Settings</h1>
          {disk && (
            <div class="disk">
              <div class="status-line">
                <span>{formatBytes(disk.available)} free</span>
                <span class="muted">of {formatBytes(disk.total)}</span>
              </div>
              <progress
                max="100"
                value={disk.percentUsed}
                aria-label="Disk space used"
              ></progress>
            </div>
          )}
        </div>

        {error && (
          <p class="notice error" role="alert">
            {error}
          </p>
        )}
        {saved && (
          <p class="notice" role="status">
            Settings saved.
          </p>
        )}

        <form method="post" action="/settings">
          <section class="section">
            <h2>Downloads</h2>

            <div class="field">
              <label for="maxConcurrentDownloads">Downloads at a time</label>
              <input
                type="number"
                min="1"
                max="10"
                id="maxConcurrentDownloads"
                name="maxConcurrentDownloads"
                value={settings.maxConcurrentDownloads}
              />
              <span class="hint">Others wait until one is finished.</span>
            </div>

            <div class="field">
              <label for="speedLimit">Speed limit</label>
              <div class="inline">
                <input
                  type="number"
                  min="0"
                  step="0.1"
                  id="speedLimit"
                  name="speedLimit"
                  value={Number(settings.speedLimit) > 0 ? settings.speedLimit : ""}
                  placeholder="None"
                />
                MB/s
              </div>
              <span class="hint">
                Keeps some of your internet connection free for others. Leave
                empty for full speed.
              </span>
            </div>

            <div class="field">
              <label for="downloadFrom">Only download between</label>
              <div class="inline">
                <input
                  type="time"
                  id="downloadFrom"
                  name="downloadFrom"
                  value={settings.downloadFrom}
                />
                and
                <input
                  type="time"
                  name="downloadTo"
                  aria-label="End of the download hours"
                  value={settings.downloadTo}
                />
              </div>
              <span class="hint">
                For example only at night. Leave both empty to download at any
                time. The server's clock says {new Date().toTimeString().slice(0, 5)}.
              </span>
            </div>
          </section>

          <section class="section">
            <h2>Messages on your phone</h2>
            <div class="field">
              <label for="notifyUrl">Send messages to</label>
              <input
                type="text"
                id="notifyUrl"
                name="notifyUrl"
                value={settings.notifyUrl}
                placeholder="Off"
              />
              <span class="hint">
                Tells you when a download finishes or fails. Install the free app{" "}
                <a href="https://ntfy.sh">ntfy</a>, subscribe to a name nobody
                can guess, and enter it here like this:
                https://ntfy.sh/your-secret-name
              </span>
              {settings.notifyUrl && !error && (
                <div class="inline">
                  <button
                    type="button"
                    class="button"
                    hx-post="/settings/test-notification"
                    hx-target="#notification-result"
                    hx-disabled-elt="this"
                  >
                    Send a test
                  </button>
                  <span id="notification-result" role="status"></span>
                </div>
              )}
            </div>
          </section>

          <section class="section">
            <h2>New books and updates</h2>
            <CatalogStatus />
            <div class="field">
              <label for="schedule">Check for them</label>
              <select id="schedule" name="schedule">
                {Object.entries(SCHEDULES).map(([value, label]) => (
                  <option
                    value={value}
                    selected={value === settings.catalogSyncInterval}
                  >
                    {label}
                  </option>
                ))}
                <option value="custom" selected={!isPreset}>
                  At another time (for experts)
                </option>
              </select>
              <span class="hint">Also updates the books you have chosen in your library.</span>
            </div>
            <div class="field custom-schedule">
              <label for="catalogSyncInterval">Time as a cron expression</label>
              <input
                type="text"
                id="catalogSyncInterval"
                name="catalogSyncInterval"
                value={settings.catalogSyncInterval}
              />
              <span class="hint">
                In the server's time zone, e.g. 30 3 * * * for every day at 3:30.
              </span>
            </div>
            <div class="field">
              <span class="label">Check right away</span>
              <div class="inline">
                <button
                  type="button"
                  class="button"
                  hx-post="/settings/sync"
                  hx-target="#sync-result"
                  hx-disabled-elt="this"
                >
                  <Icon name="refresh" />
                  Check now
                </button>
                <span id="sync-result" role="status"></span>
              </div>
            </div>
          </section>

          <details class="section advanced" open={error !== undefined}>
            <summary>
              <h2>Advanced</h2>
              <span class="muted">You can usually leave these as they are.</span>
            </summary>
            <div class="field">
              <label for="downloadFolder">Folder for downloads</label>
              <input
                type="text"
                id="downloadFolder"
                name="downloadFolder"
                value={settings.downloadFolder}
              />
              <span class="hint">Files you already have are not moved.</span>
            </div>
            <div class="field">
              <label for="kiwixServeUrl">Address of Kiwix</label>
              <input
                type="text"
                id="kiwixServeUrl"
                name="kiwixServeUrl"
                value={settings.kiwixServeUrl}
                placeholder="Automatic"
              />
              <span class="hint">
                Leave empty to use the address you open this app with. Only
                needed if kiwix-serve has its own address, e.g.
                https://kiwix.example.com.
              </span>
            </div>
          </details>

          <div class="save-bar">
            <button class="button primary">Save settings</button>
          </div>
        </form>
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
    return "The address of Kiwix has to start with http:// or https://.";
  }

  const parallel = Number(settings.maxConcurrentDownloads);
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 10) {
    return "Downloads at a time has to be a number from 1 to 10.";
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

app.get("/", (c) =>
  c.html(
    <SettingsPage
      settings={getAllSettings()}
      saved={c.req.query("saved") !== undefined}
    />
  )
);

app.post("/", async (c) => {
  const body = await c.req.parseBody();
  const settings = getAllSettings();
  for (const key of Object.keys(settings) as (keyof AppSettings)[]) {
    const value = body[key];
    if (typeof value === "string") settings[key] = value.trim();
  }
  if (typeof body.schedule === "string" && body.schedule !== "custom") {
    settings.catalogSyncInterval = body.schedule;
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

  return c.redirect("/settings?saved");
});

app.post("/test-notification", async (c) => {
  try {
    await sendNotification("Shelfstead", "Notifications are working.");
    return c.html(<>Sent.</>);
  } catch (err) {
    return c.html(
      <span class="error-text">Not sent: {(err as Error).message}</span>
    );
  }
});

app.post("/sync", async (c) => {
  try {
    await refreshCatalog();
    return c.html(
      <>
        Everything is up to date.
        <div hx-swap-oob="outerHTML:#catalog-status">
          <CatalogStatus />
        </div>
      </>
    );
  } catch (err) {
    return c.html(
      <span class="error-text">
        Could not get the catalog: {(err as Error).message}
      </span>
    );
  }
});

export default app;
