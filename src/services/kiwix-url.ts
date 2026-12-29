import { getSetting } from "./settings.js";

/**
 * Address of kiwix-serve for links. Unless a fixed one is configured, it is on
 * the host the visitor used to reach this app, so links work from every network
 * the server is reachable on (LAN, .local name, VPN).
 */
export function getKiwixUrl(hostHeader: string | undefined): string {
  const fixed = getSetting("kiwixServeUrl");
  if (fixed) return fixed.replace(/\/+$/, "");

  const appUrl = `http://${hostHeader}`;
  const hostname =
    hostHeader && URL.canParse(appUrl) ? new URL(appUrl).hostname : "localhost";
  return `http://${hostname}:${process.env.KIWIX_PORT || "8080"}`;
}

/** Name kiwix-serve gives a file in its addresses */
export function getKiwixBookName(fileName: string): string {
  return fileName
    .replace(/\.zim$/i, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .replace(/ /g, "_")
    .replace(/\+/g, "plus");
}
