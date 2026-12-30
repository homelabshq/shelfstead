const ARCHIVE = "https://archive.org";

export interface ArchiveItem {
  id: string;
  title: string;
  description: string;
  creator: string;
  date: string;
  downloads: number;
}

export interface ArchiveFile {
  name: string;
  size: number;
  sha1: string | null;
  url: string;
  /** Addresses of the same file on the servers that have a copy */
  mirrors: string[];
}

async function getJson<T>(url: string): Promise<T> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    return (await response.json()) as T;
  } catch (err) {
    throw new Error(
      `The Internet Archive does not respond, try again later (${(err as Error).message}).`
    );
  }
}

/** Fields hold a string or, if there are several values, a list of them */
const first = (value: unknown): string =>
  String((Array.isArray(value) ? value[0] : value) ?? "");

/** Descriptions are HTML written by the uploader */
const plainText = (html: string): string =>
  html
    .slice(0, 5000) // More than is ever shown
    .replace(/<[^<>]*(>|$)/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

// Titles of old copies of Kiwix's own files, which would hide everything else
const KIWIX_TITLES =
  "wikipedia wiktionary wikisource wikibooks wikiquote wikivoyage wikiversity wikinews gutenberg ted phet stackexchange".split(
    " "
  );

/** Uploads that mention ZIM files, most downloaded first */
export async function searchArchive(
  text: string
): Promise<{ items: ArchiveItem[]; total: number }> {
  // Only letters and numbers, as everything else has a meaning in queries
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const unwanted = KIWIX_TITLES.filter(
    (title) => !words.some((word) => word.toLowerCase() === title)
  );
  const query = [
    '(kiwix OR openzim OR streetzim OR "zim file")',
    "mediatype:(data OR software OR web OR texts)",
    // More such copies, code repositories and apps
    "NOT collection:(wikiteam OR github_narabot_mirror OR apkarchive)",
    `NOT title:(${unwanted.join(" OR ")})`,
    ...words.map((word) => `"${word}"`),
  ].join(" AND ");

  const params = new URLSearchParams({
    q: query,
    rows: "30",
    output: "json",
    "sort[]": "downloads desc",
    "fl[]": "identifier,title,description,creator,publicdate,downloads",
  });
  const { response } = await getJson<{
    response?: { numFound: number; docs: Record<string, unknown>[] };
  }>(`${ARCHIVE}/advancedsearch.php?${params}`);

  return {
    total: response?.numFound ?? 0,
    items: (response?.docs ?? []).map((doc) => ({
      id: first(doc.identifier),
      title: first(doc.title) || first(doc.identifier),
      description: plainText(first(doc.description)),
      creator: first(doc.creator),
      date: first(doc.publicdate).slice(0, 10),
      downloads: Number(doc.downloads) || 0,
    })),
  };
}

interface ArchiveLocation {
  server: string;
  dir: string;
}

/** The ZIM files of an upload that can be downloaded, newest name first */
export async function getArchiveFiles(
  id: string
): Promise<{ title: string; files: ArchiveFile[] }> {
  const item = await getJson<{
    metadata?: Record<string, unknown>;
    dir?: string;
    workable_servers?: string[];
    alternate_locations?: { workable?: ArchiveLocation[] };
    files?: { name: string; size?: string; sha1?: string; private?: string }[];
  }>(`${ARCHIVE}/metadata/${encodeURIComponent(id)}`);

  // Several servers have a copy. The usual address leads to any one of them.
  const locations = [
    ...(item.workable_servers ?? []).map((server) => ({ server, dir: item.dir })),
    ...(item.alternate_locations?.workable ?? []),
  ].filter(
    ({ server, dir }) => /^[\w.-]+\.archive\.org$/.test(server) && dir?.startsWith("/")
  );
  const encodePath = (path: string) =>
    path.split("/").map(encodeURIComponent).join("/");

  const files = (item.files ?? [])
    .filter((file) => /\.zim$/i.test(file.name) && file.private !== "true")
    .map((file) => ({
      name: file.name,
      size: Number(file.size) || 0,
      sha1: /^[0-9a-f]{40}$/i.test(file.sha1 ?? "") ? file.sha1! : null,
      url: `${ARCHIVE}/download/${encodePath(`${id}/${file.name}`)}`,
      mirrors: locations.map(
        ({ server, dir }) => `https://${server}${encodePath(`${dir}/${file.name}`)}`
      ),
    }))
    .sort((a, b) => b.name.localeCompare(a.name));
  return { title: first(item.metadata?.title) || id, files };
}

/** Upload id and, for links to a file, its name */
export function parseArchiveUrl(
  url: URL
): { id: string; file: string | null } | null {
  if (!/^(www\.)?archive\.org$/.test(url.hostname)) return null;
  const match = url.pathname.match(/^\/(?:details|download)\/([^/]+)\/?(.*)$/);
  if (!match) return null;
  return {
    id: decodeURIComponent(match[1]),
    file: /\.zim$/i.test(match[2]) ? decodeURIComponent(match[2]) : null,
  };
}
