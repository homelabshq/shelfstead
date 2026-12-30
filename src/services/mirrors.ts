import { inArray } from "drizzle-orm";
import { db, mirrorSpeeds } from "../db/index.js";

/** Smaller files are complete before a test would pay off */
const MIN_FILE_SIZE = 32 * 1024 * 1024;

// A test ends with whichever is reached first
const TEST_BYTES = 4 * 1024 * 1024;
const TEST_MS = 6000;

/** aria2 opens 8 connections, 2 per server */
const MAX_MIRRORS = 4;

/** How long a test is good enough to start another large download with */
const FRESH_MS = 60 * 60_000;
/** How long a test helps small downloads, which don't get one of their own */
const USEFUL_MS = 24 * 60 * 60_000;

export const isWorthTesting = (fileSize: number) => fileSize >= MIN_FILE_SIZE;

export const hostName = (url: string) => new URL(url).hostname;

/** Addresses of web mirrors in a torrent file */
export function parseTorrentMirrors(torrent: Buffer): string[] {
  // The list comes after the checksums, as the keys are in alphabetical order.
  // Its strings are stored as <length>:<text>.
  const key = "8:url-listl";
  const start = torrent.lastIndexOf(key);
  if (start < 0) return [];

  const urls: string[] = [];
  let position = start + key.length;
  for (;;) {
    const colon = torrent.indexOf(":", position);
    const digits = torrent.toString("latin1", position, Math.max(colon, position));
    if (!/^\d{1,5}$/.test(digits)) return urls;
    position = colon + 1 + Number(digits);
    urls.push(torrent.toString("utf8", colon + 1, position));
  }
}

/**
 * Kiwix only names the mirrors it considers close, sometimes just one or two.
 * Its torrent files list all of them. Nothing is downloaded with BitTorrent.
 */
export async function getTorrentMirrors(
  torrentUrl: string,
  fileName: string,
  signal: AbortSignal
): Promise<string[]> {
  try {
    const response = await fetch(torrentUrl, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    return parseTorrentMirrors(Buffer.from(await response.arrayBuffer())).filter(
      (url) => /^https?:\/\//.test(url) && URL.canParse(url) && url.endsWith(`/${fileName}`)
    );
  } catch {
    return []; // The other mirrors will do
  }
}

function rememberSpeeds(speeds: Map<string, number>): void {
  const measuredAt = new Date();
  for (const [url, speed] of speeds) {
    const values = { bytesPerSecond: Math.round(speed), measuredAt };
    db.insert(mirrorSpeeds)
      .values({ host: hostName(url), ...values })
      .onConflictDoUpdate({ target: mirrorSpeeds.host, set: values })
      .run();
  }
}

/** Speeds of the mirrors that were tested recently enough */
function recallSpeeds(mirrors: string[], maxAgeMs: number): Map<string, number> {
  const rows = db
    .select()
    .from(mirrorSpeeds)
    .where(inArray(mirrorSpeeds.host, mirrors.map(hostName)))
    .all()
    .filter(({ measuredAt }) => Date.now() - measuredAt.getTime() < maxAgeMs);
  const byHost = new Map(rows.map((row) => [row.host, row.bytesPerSecond]));
  return new Map(
    mirrors.flatMap((url) => {
      const speed = byHost.get(hostName(url));
      return speed === undefined ? [] : [[url, speed] as const];
    })
  );
}

/**
 * Download a bit from the middle of the file and return the bytes per second.
 * 0 if the mirror doesn't work or has another file.
 */
async function measureSpeed(
  url: string,
  fileSize: number,
  signal: AbortSignal
): Promise<number> {
  const from = Math.floor(fileSize / 2);
  const to = Math.min(from + TEST_BYTES, fileSize) - 1;
  let bytes = 0;
  let start = 0;
  try {
    const response = await fetch(url, {
      headers: { Range: `bytes=${from}-${to}`, "Accept-Encoding": "identity" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(TEST_MS)]),
    });
    const total = response.headers.get("content-range")?.split("/")[1];
    if (response.status !== 206 || Number(total) !== fileSize || !response.body) {
      await response.body?.cancel();
      return 0;
    }
    // Connecting takes long for distant mirrors but only happens once
    start = performance.now();
    for await (const chunk of response.body) bytes += chunk.length;
  } catch {
    // Out of time, or the connection broke: what arrived until then counts
  }
  return bytes > 0 ? (bytes / Math.max(performance.now() - start, 1)) * 1000 : 0;
}

/** Test mirrors at the same time. Returns bytes per second by address. */
export async function measureMirrors(
  mirrors: string[],
  fileSize: number,
  signal: AbortSignal
): Promise<Map<string, number>> {
  const speeds = new Map(
    await Promise.all(
      mirrors.map(
        async (url) => [url, await measureSpeed(url, fileSize, signal)] as const
      )
    )
  );
  // Results of a test that was cut short say nothing
  if (!signal.aborted) rememberSpeeds(speeds);
  return speeds;
}

/** The fastest mirrors for a large file, from a recent test or a new one */
export async function findFastest(
  mirrors: string[],
  fileSize: number,
  signal: AbortSignal,
  forceTest: boolean
): Promise<string[]> {
  const known = recallSpeeds(mirrors, FRESH_MS);
  const isKnown = !forceTest && known.size === mirrors.length;
  const picked = isKnown ? pickFastest(known) : [];
  return picked.length > 0
    ? picked
    : pickFastest(await measureMirrors(mirrors, fileSize, signal));
}

/** All mirrors but the ones that were slow lately, for files too small to test */
export function withoutSlow(mirrors: string[]): string[] {
  const known = recallSpeeds(mirrors, USEFUL_MS);
  const fast = pickFastest(known);
  // One that didn't work may only have lacked that other file
  return mirrors.filter((url) => !known.get(url) || fast.includes(url));
}

/**
 * Compare the mirrors a download uses with others. Returns the ones to continue
 * with, or null to leave it as it is.
 */
export async function findFaster(
  used: string[],
  mirrors: string[],
  fileSize: number,
  signal: AbortSignal,
  getUsedSpeeds: () => Promise<Map<string, number>>
): Promise<string[] | null> {
  // Some servers refuse further connections, so don't test the used ones. Of the
  // others, only the most promising are worth the traffic.
  const known = recallSpeeds(mirrors, USEFUL_MS);
  const others = mirrors
    .filter((url) => !used.includes(url))
    .sort((a, b) => (known.get(b) ?? 0) - (known.get(a) ?? 0))
    .slice(0, MAX_MIRRORS);
  const speeds = await measureMirrors(others, fileSize, signal);
  if (signal.aborted) return null;
  const current = await getUsedSpeeds();
  const usedSpeeds = new Map(used.map((url) => [url, current.get(url) ?? 0]));
  rememberSpeeds(usedSpeeds);
  for (const [url, speed] of usedSpeeds) speeds.set(url, speed);
  return shouldSwitch(used, speeds) ? pickFastest(speeds) : null;
}

/**
 * The mirrors worth using. Much slower ones would add little, but hold up the
 * end of the download with the pieces they are still working on.
 */
export function pickFastest(speeds: Map<string, number>): string[] {
  const best = Math.max(0, ...speeds.values());
  return [...speeds]
    .filter(([, speed]) => speed > 0 && speed >= best / 5)
    .sort(([, a], [, b]) => b - a)
    .slice(0, MAX_MIRRORS)
    .map(([url]) => url);
}

/**
 * Whether other mirrors than the used ones should take over. Speeds always vary
 * a bit, so this needs a clear difference.
 */
export function shouldSwitch(used: string[], speeds: Map<string, number>): boolean {
  const best = Math.max(0, ...speeds.values());
  const usedSpeeds = used.map((url) => speeds.get(url) ?? 0);
  return (
    best > 0 &&
    (best >= 2 * Math.max(...usedSpeeds) ||
      usedSpeeds.some((speed) => speed < best / 20))
  );
}
