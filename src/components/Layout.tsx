import { createHash } from "crypto";
import { readFileSync } from "fs";
import { raw } from "hono/html";
import type { FC, PropsWithChildren } from "hono/jsx";
import { Icon, type IconName } from "./Icon.js";
import { countActiveDownloads } from "../services/downloader.js";

type Page = "browse" | "sources" | "downloads" | "library" | "settings";

type LayoutProps = PropsWithChildren<{
  title: string;
  activeNav: Page;
}>;

/** URL that changes with the file, so browsers never use an outdated copy */
function asset(path: string): string {
  const hash = createHash("sha256").update(readFileSync(`./public${path}`));
  return `${path}?v=${hash.digest("hex").slice(0, 10)}`;
}

const STYLES = asset("/styles/app.css");
const HTMX = asset("/scripts/htmx.min.js");
const SCRIPT = asset("/scripts/app.js");

const PAGES: { id: Page; label: string; icon: IconName }[] = [
  { id: "browse", label: "Find", icon: "search" },
  { id: "sources", label: "Add more", icon: "plus" },
  { id: "library", label: "My library", icon: "library" },
  { id: "downloads", label: "Downloads", icon: "download" },
  { id: "settings", label: "Settings", icon: "settings" },
];

/** Number of unfinished downloads in the navigation */
export function DownloadCount({ outOfBand }: { outOfBand?: boolean }) {
  const count = countActiveDownloads();
  return (
    <span
      id="download-count"
      class="count"
      title="Unfinished downloads"
      hidden={count === 0}
      hx-swap-oob={outOfBand ? "true" : undefined}
    >
      {count}
    </span>
  );
}

export const Layout: FC<LayoutProps> = ({ children, title, activeNav }) => {
  return (
    <>
      {raw("<!DOCTYPE html>")}
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta
            name="viewport"
            content="width=device-width, initial-scale=1, viewport-fit=cover"
          />
          <meta
            name="theme-color"
            content="#ffffff"
            media="(prefers-color-scheme: light)"
          />
          <meta
            name="theme-color"
            content="#1a2226"
            media="(prefers-color-scheme: dark)"
          />
          <title>{`${title} - Shelfstead`}</title>
          <link rel="icon" href="/images/icon-32.png" sizes="32x32" />
          <link rel="icon" href="/images/icon.svg" type="image/svg+xml" />
          <link rel="apple-touch-icon" href="/images/icon-180.png" />
          <link rel="manifest" href="/images/app.webmanifest" />
          <link rel="stylesheet" href={STYLES} />
          <script defer src={HTMX}></script>
          <script defer src={SCRIPT}></script>
        </head>
        <body>
          <header class="topbar">
            <div class="container">
              <a class="brand" href="/browse">
                <img src="/images/logo.svg" width="28" height="28" alt="" />
                Shelfstead
              </a>
              <nav aria-label="Main">
                {PAGES.map(({ id, label, icon }) => (
                  <a
                    href={`/${id}`}
                    aria-current={id === activeNav ? "page" : undefined}
                  >
                    <Icon name={icon} />
                    {label}
                    {id === "downloads" && <DownloadCount />}
                  </a>
                ))}
              </nav>
            </div>
          </header>
          <main class="container">{children}</main>

          <dialog id="confirm" aria-labelledby="question">
            <form method="dialog">
              <p id="question"></p>
              <div class="buttons">
                <button class="button">Go back</button>
                <button class="button primary" value="ok">
                  OK
                </button>
              </div>
            </form>
          </dialog>
          <div id="toast" class="toast" role="alert" hidden></div>
        </body>
      </html>
    </>
  );
};
