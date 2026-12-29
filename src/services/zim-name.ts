export interface ZimRelease {
  /** Identifies a book across releases, e.g. "wikipedia_en_all_maxi" */
  series: string;
  /** Release period, e.g. "2026-08" or "2026-11a". Sorts chronologically as a string. */
  release: string | null;
}

/**
 * Split a ZIM file name (or its download URL) into series and release.
 *
 * Kiwix gives every release a new catalog id, and variants such as maxi/nopic
 * share the same catalog name, so the file name is the only stable link between
 * a local file and newer releases of the same book.
 */
export function parseZimName(fileNameOrUrl: string): ZimRelease {
  const name = fileNameOrUrl
    .slice(fileNameOrUrl.lastIndexOf("/") + 1)
    .replace(/\.meta4$/i, "")
    .replace(/\.zim$/i, "");

  const match = name.match(/^(.+)_(\d{4}-\d{2}(?:-\d{2})?[a-z]?)$/);
  return match
    ? { series: match[1], release: match[2] }
    : { series: name, release: null };
}

const VARIANT_LABELS: Record<string, string> = {
  maxi: "Complete, with pictures",
  full: "Complete",
  nopic: "Without pictures",
  mini: "Introductions only",
};

/** Describes which variant of a book a file contains, e.g. for "..._nopic_2026-08.zim" */
export function variantLabel(fileNameOrUrl: string): string | null {
  const { series } = parseZimName(fileNameOrUrl);
  return VARIANT_LABELS[series.slice(series.lastIndexOf("_") + 1)] ?? null;
}
