import { XMLParser } from "fast-xml-parser";
import type { NewCatalogBook } from "../db/schema.js";

const KIWIX_CATALOG_URL =
  "https://download.kiwix.org/library/library_zim.xml";

interface KiwixBook {
  "@_id": string;
  "@_name": string;
  "@_title": string;
  "@_description"?: string;
  "@_language"?: string;
  "@_creator"?: string;
  "@_publisher"?: string;
  "@_date"?: string;
  "@_size"?: string;
  "@_url"?: string;
  "@_favicon"?: string;
  "@_tags"?: string;
  "@_mediaCount"?: string;
  "@_articleCount"?: string;
}

interface KiwixLibrary {
  library?: { book?: KiwixBook[] } | string;
}

export async function fetchCatalog(): Promise<string> {
  const response = await fetch(KIWIX_CATALOG_URL, {
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to fetch catalog: ${response.status} ${response.statusText}`
    );
  }
  return response.text();
}

function parseTagsString(tagsString: string | undefined) {
  const userTags: string[] = [];
  const special = new Map<string, string>();

  for (const tag of splitList(tagsString, ";")) {
    if (tag.startsWith("_")) {
      const separator = tag.indexOf(":");
      if (separator > 0) {
        special.set(tag.slice(1, separator), tag.slice(separator + 1));
      }
    } else {
      userTags.push(tag);
    }
  }

  const flag = (name: string) =>
    special.has(name) ? special.get(name) === "yes" : null;

  return {
    tags: userTags.length > 0 ? userTags.join(";") : null,
    category: special.get("category") ?? null,
    hasFtIndex: flag("ftindex"),
    hasPictures: flag("pictures"),
    hasVideos: flag("videos"),
    hasDetails: flag("details"),
  };
}

export function splitList(value: string | null | undefined, separator: string) {
  return (value ?? "")
    .split(separator)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function parseCatalog(xml: string): NewCatalogBook[] {
  // A cut-off response would otherwise parse fine and look like a smaller catalog
  if (!xml.trimEnd().endsWith("</library>")) {
    throw new Error("Catalog is incomplete or not a Kiwix library file");
  }

  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    isArray: (name) => name === "book",
  });

  const { library } = parser.parse(xml) as KiwixLibrary;
  const books = typeof library === "object" ? (library.book ?? []) : [];
  if (books.length === 0) {
    throw new Error("Catalog contains no books");
  }

  const syncedAt = new Date();
  const toInt = (value: string | undefined) =>
    value ? parseInt(value, 10) : null;

  return books.map((book) => ({
    id: book["@_id"],
    name: book["@_name"],
    title: book["@_title"],
    description: book["@_description"] ?? null,
    language: book["@_language"] ?? null,
    creator: book["@_creator"] ?? null,
    publisher: book["@_publisher"] ?? null,
    date: book["@_date"] ?? null,
    size: toInt(book["@_size"]),
    url: book["@_url"] ?? null,
    favicon: book["@_favicon"] ?? null,
    ...parseTagsString(book["@_tags"]),
    mediaCount: toInt(book["@_mediaCount"]),
    articleCount: toInt(book["@_articleCount"]),
    syncedAt,
  }));
}
