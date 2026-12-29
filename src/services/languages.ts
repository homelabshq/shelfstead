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
