import { basename } from "path";
import { getArchiveFiles, parseArchiveUrl, type ArchiveFile } from "./archive.js";
import { TemporaryError } from "./temporary-error.js";
import { isZimHeader, ZIM_HEADER_SIZE } from "./zim-file.js";

export interface LinkInfo {
  fileName: string;
  size: number;
  sha1: string | null;
  /** Other addresses of the same file, if there are any */
  mirrors: string[];
}

/** File name for a name from elsewhere, in a form kiwix-serve doesn't change */
export function safeFileName(name: string): string {
  const safe = basename(name.replace(/\\/g, "/"))
    .replace(/\.zim$/i, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "_")
    .replace(/^[._-]+/, "");
  // File systems allow 255 bytes, which is not the same as letters
  const short = Buffer.from(safe).subarray(0, 200).toString().replace(/\uFFFD$/, "");
  return short ? `${short}.zim` : "";
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // Not valid percent-encoding
  }
}

const nameFromPath = (url: string) => decode(new URL(url).pathname);

/** Name in a Content-Disposition header; names with accents are encoded */
function nameFromHeader(header: string | null): string | undefined {
  const encoded = header?.match(/filename\*=[^']*'[^']*'([^;]+)/i)?.[1];
  return encoded
    ? decode(encoded.trim())
    : header?.match(/filename="?([^";]+)"?/i)?.[1];
}

/** Read the first bytes of a response without downloading the rest */
async function readStart(response: Response, length: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  while (reader && size < length) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader?.cancel();
  return Buffer.concat(chunks).subarray(0, length);
}

/** Find out what a link leads to. Fails if that isn't a ZIM file. */
export async function getLinkInfo(link: string): Promise<LinkInfo> {
  const response = await fetch(link, {
    // Asking for the start tells the size and whether it is a ZIM file at once
    headers: {
      Range: `bytes=0-${ZIM_HEADER_SIZE - 1}`,
      "Accept-Encoding": "identity",
    },
    signal: AbortSignal.timeout(30_000),
  }).catch((err: Error) => {
    const cause = (err.cause as Error | undefined)?.message ?? err.message;
    throw new TemporaryError(`The link can't be opened: ${cause}`);
  });
  if (!response.ok) {
    await response.body?.cancel();
    const { status } = response;
    const isBusy = status === 429 || status >= 500;
    throw new (isBusy ? TemporaryError : Error)(
      `The link can't be opened: the server says ${status}`
    );
  }
  if (!isZimHeader(await readStart(response, ZIM_HEADER_SIZE))) {
    throw new Error("The link doesn't lead to a ZIM file");
  }

  const total = response.headers.get("content-range")?.split("/")[1];
  const size = Number(total ?? response.headers.get("content-length"));
  if (!size) throw new Error("The server doesn't tell the size of the file");

  const fileName = [
    nameFromHeader(response.headers.get("content-disposition")),
    nameFromPath(link),
    nameFromPath(response.url),
  ]
    .filter((name) => /\.zim$/i.test(name ?? ""))
    .map((name) => safeFileName(name!))
    .find(Boolean);
  if (!fileName) throw new Error("The link has no file name ending in .zim");

  const file = await findArchiveFile(link);
  return { fileName, size, sha1: file?.sha1 ?? null, mirrors: file?.mirrors ?? [] };
}

/** What the Internet Archive knows about a file, if the link leads there */
async function findArchiveFile(link: string): Promise<ArchiveFile | null> {
  const upload = parseArchiveUrl(new URL(link));
  if (!upload?.file) return null;
  // Without its checksum, the one inside of the ZIM file is used
  const item = await getArchiveFiles(upload.id).catch(() => null);
  return item?.files.find(({ name }) => name === upload.file) ?? null;
}
