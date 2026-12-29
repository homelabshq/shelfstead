const names = new Intl.DisplayNames("en", {
  type: "language",
  fallback: "none",
});

/** English name for a catalog language code, or the code if it is unknown */
export function languageName(code: string): string {
  try {
    return names.of(code) ?? code;
  } catch {
    return code; // Not a valid language code
  }
}

/**
 * The catalog language a browser prefers, from its Accept-Language header.
 * Browsers say "en" and the catalog says "eng", so they are matched by name.
 */
export function preferredLanguage(
  header: string | undefined,
  available: string[]
): string {
  const byName = new Map(available.map((code) => [languageName(code), code]));
  for (const part of (header ?? "").split(",")) {
    const code = part.split(";")[0].trim().split("-")[0];
    const match = code && code !== "*" && byName.get(languageName(code));
    if (match) return match;
  }
  return "";
}
