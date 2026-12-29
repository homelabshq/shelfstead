import { open, readFile, rename, writeFile } from "fs/promises";
import { join } from "path";
import type { LocalZimWithCatalog } from "./library.js";
import { getBookIcon } from "./catalog.js";
import { parseZimName } from "./zim-name.js";

const KIWIX_LIBRARY_FILE = "kiwix-library.opds";

const ZIM_MAGIC = 72173914;

/** Read the UUID kiwix-serve identifies a book by from the ZIM file header */
async function readZimId(filePath: string): Promise<string | null> {
  const file = await open(filePath);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(24), 0, 24, 0);
    if (bytesRead < 24 || buffer.readUInt32LE(0) !== ZIM_MAGIC) return null;
    return buffer
      .toString("hex", 8, 24)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  } finally {
    await file.close();
  }
}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

function escapeXml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ESCAPES[char]);
}

function element(name: string, value: string | number | null | undefined) {
  return value === null || value === undefined || value === ""
    ? ""
    : `<${name}>${escapeXml(String(value))}</${name}>`;
}

/** One library entry, in the form kiwix-manage writes it */
function renderEntry(id: string, zim: LocalZimWithCatalog): string {
  const book = zim.catalogInfo;
  const icon = book && getBookIcon(book.id);
  const { series, release } = parseZimName(zim.fileName);
  const month = release?.slice(0, 7);
  const tags = [book?.tags, book?.category && `_category:${book.category}`];

  return [
    "<entry>",
    element("id", `urn:uuid:${id}`),
    element("title", book?.title ?? series),
    month ? element("updated", `${month}-01T00:00:00Z`) : "",
    element("summary", book?.description),
    element("language", book?.language),
    element("name", book?.name ?? series),
    element("category", book?.category),
    element("tags", tags.filter(Boolean).join(";")),
    element("articleCount", book?.articleCount),
    element("mediaCount", book?.mediaCount),
    icon
      ? `<link rel="http://opds-spec.org/image/thumbnail" href="data:image/png;base64,${icon.toString("base64")}" type="image/png;width=48;height=48;scale=1"/>`
      : "",
    book?.creator ? `<author>${element("name", book.creator)}</author>` : "",
    book?.publisher
      ? `<publisher>${element("name", book.publisher)}</publisher>`
      : "",
    `<link rel="http://opds-spec.org/acquisition/open-access" href="${escapeXml(zim.fileName)}" type="application/x-zim" length="${zim.fileSize ?? 0}"/>`,
    "</entry>",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Write a library file (OPDS, needs kiwix-serve 4+) listing the local ZIMs.
 * With --monitorLibrary, kiwix-serve reloads it, so new downloads show up
 * without a restart.
 */
export async function writeKiwixLibrary(
  folder: string,
  zims: LocalZimWithCatalog[]
): Promise<void> {
  const target = join(folder, KIWIX_LIBRARY_FILE);
  try {
    const entries = await Promise.all(
      zims.map(async (zim) => {
        const id = await readZimId(zim.filePath).catch(() => null);
        return id ? [renderEntry(id, zim)] : []; // Skip unreadable files
      })
    );

    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="https://specs.opds.io/opds-1.2">',
      ...entries.flat(),
      "</feed>",
      "",
    ].join("\n");

    if (xml === (await readFile(target, "utf-8").catch(() => null))) return;

    // Rename into place so kiwix-serve never reads a half-written file
    await writeFile(`${target}.tmp`, xml);
    await rename(`${target}.tmp`, target);
  } catch (err) {
    console.error(`Could not write ${target}:`, err);
  }
}
