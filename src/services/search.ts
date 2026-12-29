export interface SearchText {
  title: string;
  name: string;
  keywords: string;
  description: string;
  articleCount: number;
}

export interface SearchIndex {
  title: string;
  titleWords: string[];
  nameWords: string[];
  keywords: string[];
  descriptionWords: string[];
  /** Title and name without spaces, so "stackoverflow" finds "Stack Overflow" */
  joined: string;
  /** 0 to about 9, by number of articles */
  popularity: number;
}

export interface Query {
  text: string;
  words: string[];
}

const STOP_WORDS = new Set(
  "a an and about for from how i in is it my of on or the to what where with".split(" ")
);
// Parts of technical names that say nothing about the content
const NAME_NOISE = new Set("all com org net io en maxi mini nopic full".split(" "));

/** Lowercase and strip accents so "ecole" finds "École" */
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function toWords(text: string): string[] {
  return normalize(text).split(/[^\p{L}\p{N}+#]+/u).filter(Boolean);
}

const join = (text: string) => normalize(text).replace(/[^\p{L}\p{N}+#]+/gu, "");

export function createIndex(text: SearchText): SearchIndex {
  return {
    title: toWords(text.title).join(" "),
    titleWords: toWords(text.title),
    nameWords: toWords(text.name.replace(/_/g, " ")).filter(
      (word) => !NAME_NOISE.has(word)
    ),
    keywords: toWords(text.keywords),
    descriptionWords: toWords(text.description),
    joined: `${join(text.title)} ${join(text.name)}`,
    popularity: Math.log10(text.articleCount + 1) * 1.2,
  };
}

export function parseQuery(text: string): Query {
  const words = [...new Set(toWords(text))];
  const meaningful = words.filter((word) => !STOP_WORDS.has(word));
  return {
    text: toWords(text).join(" "),
    words: meaningful.length > 0 ? meaningful : words,
  };
}

function matchWord(index: SearchIndex, word: string): number {
  // Short Latin fragments match far too much ("ted" in "illustrated")
  const allowInside = word.length >= 4 || /[^\p{Script=Latin}\p{N}]/u.test(word);
  let best = 0;
  const check = (
    candidates: string[],
    exact: number,
    prefix: number,
    inside: number
  ) => {
    if (best >= exact) return;
    for (const candidate of candidates) {
      if (candidate === word) best = Math.max(best, exact);
      else if (candidate.startsWith(word)) best = Math.max(best, prefix);
      else if (inside && allowInside && candidate.includes(word)) {
        best = Math.max(best, inside);
      }
    }
  };
  check(index.titleWords, 10, 7, 3);
  check(index.nameWords, 8, 5, 2);
  check(index.keywords, 5, word.length > 2 ? 3 : 0, 0);
  check(index.descriptionWords, 3, word.length > 2 ? 2 : 0, 0);
  return best;
}

function scoreWord(index: SearchIndex, word: string): number {
  const score = matchWord(index, word);
  if (score > 0 || word.length < 4 || !word.endsWith("s")) return score;
  return matchWord(index, word.slice(0, -1)) * 0.9; // "guides" finds "guide"
}

/**
 * How well a book matches, 0 if it doesn't. With matchAny, books that contain
 * only some of the words count too.
 */
export function score(index: SearchIndex, query: Query, matchAny = false): number {
  const { text, words } = query;
  if (words.length === 0) return 0;

  const scores = words.map((word) => scoreWord(index, word));
  let total = scores.reduce((sum, value) => sum + value, 0) / words.length;

  const joined = text.replace(/ /g, "");
  if (joined.length >= 5 && index.joined.includes(joined)) {
    total = Math.max(total, 9);
  } else if (matchAny ? total === 0 : scores.includes(0)) {
    return 0;
  }

  if (index.title === text) total += 30;
  else if (index.title.startsWith(`${text} `)) total += 8;
  else if (index.title.startsWith(text)) total += 4;
  else if (words.length > 1 && ` ${index.title} `.includes(` ${text} `)) total += 4;

  return total + index.popularity;
}

/** Number of typos between two words: wrong, missing, extra or swapped letters */
function distance(a: string, b: string): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + (same ? 0 : 1)
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length];
}

/** How often each word occurs in titles, names and keywords */
export function createVocabulary(indexes: SearchIndex[]): Map<string, number> {
  const vocabulary = new Map<string, number>();
  for (const index of indexes) {
    for (const word of new Set([
      ...index.titleWords,
      ...index.nameWords,
      ...index.keywords,
    ])) {
      vocabulary.set(word, (vocabulary.get(word) ?? 0) + 1);
    }
  }
  return vocabulary;
}

/** Replace misspelled words by similar known ones. Null if there is nothing to fix. */
export function correctQuery(
  query: Query,
  vocabulary: Map<string, number>
): string | null {
  let changed = false;
  const words = query.words.map((word) => {
    if (word.length < 4 || vocabulary.has(word)) return word;

    const allowed = word.length >= 8 ? 2 : 1;
    let best: { word: string; typos: number; count: number } | null = null;
    for (const [candidate, count] of vocabulary) {
      if (Math.abs(candidate.length - word.length) > allowed) continue;
      const typos = distance(word, candidate);
      if (
        typos <= allowed &&
        (!best ||
          typos < best.typos ||
          (typos === best.typos && count > best.count))
      ) {
        best = { word: candidate, typos, count };
      }
    }
    if (!best) return word;
    changed = true;
    return best.word;
  });
  return changed ? words.join(" ") : null;
}
