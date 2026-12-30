/** Smaller files are complete before a test would pay off */
const MIN_FILE_SIZE = 32 * 1024 * 1024;

// A test ends with whichever is reached first
const TEST_BYTES = 4 * 1024 * 1024;
const TEST_MS = 6000;

/** aria2 opens 8 connections, 2 per server */
const MAX_MIRRORS = 4;

/** Whether there is anything to gain from comparing the mirrors of a file */
export function hasChoice(mirrors: string[], fileSize: number | null): boolean {
  return mirrors.length > 1 && (fileSize ?? 0) >= MIN_FILE_SIZE;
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
  return new Map(
    await Promise.all(
      mirrors.map(
        async (url) => [url, await measureSpeed(url, fileSize, signal)] as const
      )
    )
  );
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
