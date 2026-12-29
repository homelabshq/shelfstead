// Imported first by every test file: points the app at a throwaway folder
// before the database module opens its file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "zim-library-manager-"));
export const zimFolder = join(root, "zims");

process.env.DATA_DIR = join(root, "data");
process.env.DOWNLOAD_FOLDER = zimFolder;

process.on("exit", () => rmSync(root, { recursive: true, force: true }));

export interface TestBook {
  id: string;
  file: string;
  title?: string;
  language?: string;
  tags?: string;
  sizeKb?: number;
  baseUrl?: string;
  name?: string;
  description?: string;
  articles?: number;
}

export function catalogXml(books: TestBook[]): string {
  const entries = books.map(
    (b) =>
      `<book id="${b.id}" name="${b.name ?? "test"}" title="${b.title ?? b.id}" language="${b.language ?? "eng"}" ` +
      `description="${b.description ?? ""}" articleCount="${b.articles ?? 1}" ` +
      `tags="${b.tags ?? ""}" size="${b.sizeKb ?? 1}" date="2026-01-01" favicon="aWNvbg==" ` +
      `url="${b.baseUrl ?? "http://127.0.0.1:9"}/${b.file}.meta4"/>`
  );
  return `<library version="20110515">${entries.join("\n")}</library>`;
}
