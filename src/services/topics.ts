interface Topic {
  label: string;
  /** Extra words people may search for that the catalog doesn't mention */
  keywords: string;
}

/** Readable names for the catalog's categories */
const TOPICS: Record<string, Topic> = {
  wikipedia: { label: "Wikipedia", keywords: "encyclopedia articles" },
  stack_exchange: {
    label: "Questions & answers",
    keywords: "stackexchange qa forum help community",
  },
  devdocs: {
    label: "Programming docs",
    keywords: "devdocs developer documentation reference manual coding code",
  },
  ted: { label: "TED talks", keywords: "videos lectures speeches" },
  wiktionary: {
    label: "Dictionaries",
    keywords: "dictionary words vocabulary definitions translation language",
  },
  gutenberg: {
    label: "Classic books",
    keywords: "project gutenberg ebooks novels literature reading",
  },
  books: { label: "Other books", keywords: "ebooks reading" },
  wikibooks: { label: "Textbooks", keywords: "wikibooks learning manuals" },
  wikisource: {
    label: "Historical texts",
    keywords: "wikisource documents library sources",
  },
  wikiquote: { label: "Quotes", keywords: "wikiquote quotations sayings" },
  wikivoyage: {
    label: "Travel guides",
    keywords: "wikivoyage tourism trips countries cities",
  },
  wikiversity: { label: "Learning materials", keywords: "wikiversity courses" },
  mooc: { label: "Online courses", keywords: "learning school university" },
  education: { label: "Education", keywords: "learning school teaching" },
  phet: {
    label: "Science simulations",
    keywords: "phet physics chemistry experiments interactive school",
  },
  ifixit: {
    label: "Repair guides",
    keywords: "ifixit fix phone computer electronics devices broken",
  },
  maps: { label: "Maps", keywords: "offline map openstreetmap countries roads" },
  vikidia: {
    label: "For children",
    keywords: "vikidia kids encyclopedia school",
  },
};

export const OTHER_TOPIC = "other";

/** Topic of a book. Many entries have no category, or one with its own spelling. */
export function getTopic(
  name: string,
  category: string | null,
  tags: string[]
): string {
  if (tags.includes("devdocs")) return "devdocs";
  if (name.startsWith("maps_")) return "maps";
  if (name.startsWith("libretexts.org_")) return "wikibooks";
  const id = category?.toLowerCase() ?? OTHER_TOPIC;
  return id in TOPICS ? id : OTHER_TOPIC;
}

export function topicLabel(id: string): string {
  return TOPICS[id]?.label ?? "Other websites";
}

export function topicKeywords(id: string): string {
  return TOPICS[id] ? `${TOPICS[id].label} ${TOPICS[id].keywords}` : "";
}
