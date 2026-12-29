import { desc, eq } from "drizzle-orm";
import { db, settings, websites, type Website } from "../db/index.js";
import { addLink } from "./links.js";
import { notify } from "./notify.js";

/** Kiwix's public service, which turns websites into ZIM files */
const API = "https://zimit.kiwix.org/api/v1";

/** Zimit's name for us, which it asks for to allow one website at a time */
const CLIENT_KEY = "zimitClientId";

const UNSUITABLE: Record<string, string> = {
  already_zimed: "Kiwix already offers this website. Search the catalog for it.",
  too_big_partially_already_zimed:
    "This website is too big for Zimit. Kiwix offers parts of it in the catalog.",
  not_possible_with_zimit: "This website doesn't work with Zimit.",
  scraper_needed: "This website doesn't work with Zimit.",
};

class InvalidClientError extends Error {}
class UnknownTaskError extends Error {}

interface TaskInfo {
  status: string;
  downloadLink: string | null;
  partialZim: boolean;
  progress: number | null;
}

async function callApi<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  }).catch((err: Error) => {
    throw new Error(`Zimit can't be reached: ${err.message}`);
  });
  const result = await response.json().catch(() => null);
  if (response.ok) return result as T;

  const detail = (result as { detail?: unknown } | null)?.detail as
    | {
        blacklist?: { reason: string };
        reason?: string;
        message?: string;
        error?: string;
      }
    | string
    | undefined;
  if (response.status === 429) {
    if (typeof detail === "object" && detail.reason === "invalid_unique_id") {
      throw new InvalidClientError();
    }
    throw new Error(
      "Zimit is still working on another website for you. It takes one at a time."
    );
  }
  const reason =
    typeof detail === "object"
      ? (UNSUITABLE[detail.blacklist?.reason ?? ""] ??
        detail.message ??
        detail.error)
      : detail;
  // Zimit passes on the answer of the server that does the work
  if (response.status === 404 || /HTTP 404/.test(reason ?? "")) {
    throw new UnknownTaskError("Zimit doesn't know this website any more.");
  }
  throw new Error(reason ?? `Zimit does not work right now (${response.status})`);
}

function getClientId(): string | null {
  const row = db.select().from(settings).where(eq(settings.key, CLIENT_KEY)).get();
  return row?.value ?? null;
}

function updateWebsite(taskId: string, values: Partial<Website>): void {
  db.update(websites).set(values).where(eq(websites.taskId, taskId)).run();
}

/** Websites that are being made into a ZIM file, or where that failed */
export function getWebsites(): Website[] {
  return db.select().from(websites).orderBy(desc(websites.createdAt)).all();
}

/** Ask Zimit to make a ZIM file of a website */
export async function requestWebsite(text: string): Promise<void> {
  const address = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`;
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || !/^https?:$/.test(url.protocol) || !url.hostname.includes(".")) {
    throw new Error("Enter the address of a website, e.g. https://example.com");
  }

  const request = (uniqueId: string | null) =>
    callApi<{ id: string; newUniqueId: string | null }>("/requests", {
      url: url.href,
      lang: "en",
      email: null,
      flags: {},
      uniqueId,
    });
  const { id, newUniqueId } = await request(getClientId()).catch((err) => {
    // Zimit no longer knows the name it gave us, so ask for a new one
    if (err instanceof InvalidClientError) return request(null);
    throw err;
  });

  if (newUniqueId) {
    db.insert(settings)
      .values({ key: CLIENT_KEY, value: newUniqueId })
      .onConflictDoUpdate({ target: settings.key, set: { value: newUniqueId } })
      .run();
  }
  db.insert(websites)
    .values({ taskId: id, url: url.href, createdAt: new Date() })
    .run();
}

// Zimit may not find a website for a moment, but not for half an hour
const MAX_UNKNOWN = 30;
const unknownCount = new Map<string, number>();

function failWebsite({ taskId, url }: Website, error: string): void {
  updateWebsite(taskId, { error });
  notify("Saving a website failed", `${url}: ${error}`);
}

async function checkWebsite(website: Website): Promise<void> {
  const { taskId, url } = website;
  let task: TaskInfo;
  try {
    task = await callApi<TaskInfo>(`/requests/${encodeURIComponent(taskId)}`);
    unknownCount.delete(taskId);
  } catch (err) {
    if (!(err instanceof UnknownTaskError)) throw err;
    const count = (unknownCount.get(taskId) ?? 0) + 1;
    unknownCount.set(taskId, count);
    if (count < MAX_UNKNOWN) throw err;
    unknownCount.delete(taskId);
    return failWebsite(website, err.message);
  }
  // Cancelled while waiting for the answer
  if (!getWebsites().some((site) => site.taskId === taskId)) return;

  const hasEnded = /^(succeeded|failed|canceled)$/.test(task.status);
  if (!hasEnded) {
    updateWebsite(taskId, {
      isRunning: !/^(requested|reserved)$/.test(task.status),
      progress: task.progress ?? 0,
    });
    return;
  }

  let error = "Zimit could not make a ZIM file of this website.";
  if (task.status === "succeeded" && task.downloadLink) {
    try {
      const { hostname, pathname } = new URL(url);
      const title = `${hostname}${pathname}`.replace(/^www\.|\/$/g, "");
      await addLink(task.downloadLink, {
        title: task.partialZim
          ? `${title} (incomplete, over Zimit's limits)`
          : title,
        publisher: "Zimit",
      });
      db.delete(websites).where(eq(websites.taskId, taskId)).run();
      return;
    } catch (err) {
      error = (err as Error).message;
    }
  }
  failWebsite(website, error);
}

let checking = false;

/** Look how far Zimit is, and download the files that are ready */
export async function checkWebsites(): Promise<void> {
  if (checking) return; // The last check is still waiting for an answer
  checking = true;
  try {
    for (const website of getWebsites()) {
      if (website.error) continue;
      await checkWebsite(website).catch((err: Error) =>
        console.error(`Could not check ${website.url}:`, err.message)
      );
    }
  } finally {
    checking = false;
  }
}

export async function retryWebsite(taskId: string): Promise<void> {
  updateWebsite(taskId, { error: null });
  await checkWebsites();
}

/** Forget a website, and have Zimit stop if it is still working on it */
export async function removeWebsite(taskId: string): Promise<void> {
  const website = getWebsites().find((site) => site.taskId === taskId);
  if (!website) return;
  // First, so a check that is running doesn't start the download any more
  db.delete(websites).where(eq(websites.taskId, taskId)).run();
  if (!website.error) {
    await callApi(`/requests/${encodeURIComponent(taskId)}/cancel`, {
      uniqueId: getClientId(),
    }).catch((err: Error) =>
      console.error(`Could not cancel ${website.url}:`, err.message)
    );
  }
}
