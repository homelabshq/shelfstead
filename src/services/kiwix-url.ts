import { getSetting } from "./settings.js";

/** The host the visitor used, without the port */
export function getHostname(hostHeader: string | undefined): string {
  const url = `http://${hostHeader}`;
  return hostHeader && URL.canParse(url) ? new URL(url).hostname : "localhost";
}

/**
 * Where visitors reach kiwix-serve, or our entrance to it. It is on the host
 * they used to reach this app, so links work from every network the server is
 * reachable on (LAN, .local name, VPN).
 */
export function getReaderUrl(hostHeader: string | undefined): string {
  return `http://${getHostname(hostHeader)}:${process.env.KIWIX_PORT || "8080"}`;
}

/** Address of kiwix-serve for links */
export function getKiwixUrl(hostHeader: string | undefined): string {
  const fixed = getSetting("kiwixServeUrl");
  if (fixed) return fixed.replace(/\/+$/, "");

  // Through the app, so it can let the visitor in, see reader.ts
  if (process.env.KIWIX_INTERNAL_URL) return "/read";
  return getReaderUrl(hostHeader);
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
