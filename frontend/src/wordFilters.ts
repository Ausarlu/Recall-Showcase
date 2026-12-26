/** Home-only read projection. Never derive mastery from historical mistakes. */
export const masteryOptions = [
  ["all", "全部"],
  ["learned", "已学"],
  ["not-mastered", "尚未掌握"],
  ["1", "未掌握"],
  ["2", "不稳定"],
  ["3", "基本掌握"],
  ["4", "稳定掌握"],
  ["untested", "未测试"],
] as const;
export type MasteryFilter = (typeof masteryOptions)[number][0];

type Word = {
  word: string;
  variant_forms?: string[];
  search_meanings?: string[];
  A?: { level?: number | null; due?: string | null };
  a_activity?: { learned: boolean; tested: boolean };
};

const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .trim()
    .replace(/\s+/g, " ");
const han = /\p{Script=Han}/u;

function spellingDistance(query: string, word: string): number {
  let previous = Array.from({ length: word.length + 1 }, (_, i) => i);
  let beforePrevious = previous;
  for (let i = 1; i <= query.length; i++) {
    const row = [i];
    for (let j = 1; j <= word.length; j++) {
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + Number(query[i - 1] !== word[j - 1]),
      );
      if (
        i > 1 &&
        j > 1 &&
        query[i - 1] === word[j - 2] &&
        query[i - 2] === word[j - 1]
      ) {
        row[j] = Math.min(row[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = row;
  }
  return previous[word.length];
}

function matchRank(word: Word, query: string, meaningTerms: string[]): number {
  if (!query) return 0;
  if (meaningTerms.length) {
    const meanings = word.search_meanings?.map(normalize) ?? [];
    if (meanings.includes(query)) return 0;
    return meaningTerms.every((term) =>
      meanings.some((meaning) => meaning.includes(term)),
    )
      ? 1
      : Infinity;
  }
  const spelling = normalize(word.word);
  const variants = word.variant_forms?.map(normalize) ?? [];
  if (spelling === query || variants.includes(query)) return 0;
  if (
    spelling.startsWith(query) ||
    variants.some((form) => form.startsWith(query))
  )
    return 1;
  if (spelling.includes(query) || variants.some((form) => form.includes(query)))
    return 2;
  const limit = query.length >= 8 ? 2 : 1;
  if (
    query.length < 4 ||
    query.length > 32 ||
    !/^[a-z]+$/.test(query) ||
    Math.abs(spelling.length - query.length) > limit
  )
    return Infinity;
  const distance = spellingDistance(query, spelling);
  return distance <= limit ? 2 + distance : Infinity;
}

export function filterWords<T extends Word>(
  words: T[],
  options: {
    search: string;
    mastery: MasteryFilter;
    onlyDue: boolean;
    today: string;
    tieBreak?: (a: T, b: T) => number;
  },
): T[] {
  const query = normalize(options.search).replace(/\*$/, "").trim();
  const meaningTerms = han.test(query)
    ? query.split(/[\s，、；,;]+/).filter(Boolean)
    : [];
  const matches: { word: T; rank: number }[] = [];
  for (const w of words) {
    const level = w.A?.level;
    // Compatibility for older bootstrap callers without activity projection:
    // non-null mastery is evidence of a valid formal A test, never vice versa.
    const tested = w.a_activity?.tested ?? level != null;
    const learned = w.a_activity?.learned ?? tested;
    const matchesMastery =
      options.mastery === "all" ||
      (options.mastery === "learned" && learned) ||
      (options.mastery === "untested" && !tested) ||
      (options.mastery === "not-mastered" && (level === 1 || level === 2)) ||
      (["1", "2", "3", "4"].includes(options.mastery) &&
        level === Number(options.mastery));
    if (
      !matchesMastery ||
      (options.onlyDue && !(w.A?.due && w.A.due <= options.today))
    )
      continue;
    const rank = matchRank(w, query, meaningTerms);
    if (Number.isFinite(rank)) matches.push({ word: w, rank });
  }
  return matches
    .sort(
      (a, b) => a.rank - b.rank || (options.tieBreak?.(a.word, b.word) ?? 0),
    )
    .map(({ word }) => word);
}
