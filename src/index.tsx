import { setDefaultAutoSelectFamilyAttemptTimeout } from "net";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { csrf } from "hono/csrf";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { requireLogin } from "./auth.js";
import { createReader, readRoutes } from "./reader.js";
import {
  resumeInterruptedDownloads,
  stopAllDownloads,
} from "./services/downloader.js";
import { scanLibrary } from "./services/library.js";
import {
  scheduleCatalogSync,
  syncIfEmpty,
  startMinuteTasks,
} from "./services/scheduler.js";

import browseRoutes from "./routes/browse.js";
import downloadsRoutes from "./routes/downloads.js";
import sourcesRoutes from "./routes/sources.js";
import libraryRoutes from "./routes/library.js";
import settingsRoutes from "./routes/settings.js";

// Node gives up on an address after 250 ms if the server has several, which is
// too short for servers on other continents
setDefaultAutoSelectFamilyAttemptTimeout(1000);

const app = new Hono();

app.get("/health", (c) => c.text("ok"));

app.use(compress());

// Browsers send the login along, if there is one at all, so stop other websites
// from submitting forms to the app.
// Only hosts are compared because a reverse proxy may terminate HTTPS.
app.use(
  csrf({
    origin: (origin, c) =>
      URL.canParse(origin) && new URL(origin).host === c.req.header("host"),
  })
);

const staticFiles = serveStatic({
  root: "./public",
  onFound: (_path, c) => c.header("Cache-Control", "public, max-age=86400"),
});
app.use("/images/*", staticFiles);
app.use("/scripts/*", staticFiles);
app.use("/styles/*", staticFiles);

// Not for the files above, as browsers load some of them without the login, and
// not for the health check
app.use(requireLogin(process.env.APP_AUTH));

// Home page - redirect to browse
app.get("/", (c) => c.redirect("/browse"));

// Mount routes
app.route("/browse", browseRoutes);
app.route("/downloads", downloadsRoutes);
app.route("/sources", sourcesRoutes);
app.route("/library", libraryRoutes);
app.route("/settings", settingsRoutes);
app.route("/read", readRoutes);

app.onError((err, c) => {
  // Thrown by middleware such as csrf, with the response to send
  if ("getResponse" in err) return err.getResponse();
  console.error(`${c.req.method} ${c.req.path} failed:`, err);
  return c.text(err.message, 500);
});

// Moves partial files out of the way, so it has to run before the scan
resumeInterruptedDownloads();
await scanLibrary().catch((err) =>
  console.error("Could not scan the library:", err)
);
scheduleCatalogSync();
startMinuteTasks();
syncIfEmpty();

const port = Number(process.env.PORT) || 3000;
const server = serve({ fetch: app.fetch, port }, () =>
  console.log(`Server running at http://localhost:${port}`)
);

// Without this address, visitors open kiwix-serve directly
const kiwixUrl = process.env.KIWIX_INTERNAL_URL;
const readerPort = Number(process.env.READER_PORT) || 3001;
const reader =
  kiwixUrl &&
  serve({ fetch: createReader(kiwixUrl).fetch, port: readerPort }, () =>
    console.log(`Reader running at http://localhost:${readerPort}`)
  );

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    console.log("Shutting down...");
    server.close();
    if (reader) reader.close();
    await stopAllDownloads();
    process.exit(0);
  });
}
