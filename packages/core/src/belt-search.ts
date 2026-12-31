import { taskText, type IndexEntry } from "./index-entry.ts";

export type BeltSource = "saved" | "imported" | "public";

export type BeltCandidate = {
  source: BeltSource;
  entry: IndexEntry;
};

export type BeltMatch = {
  candidate: BeltCandidate;
  covers: boolean;
  matched: string[];
  missing: string[];
};

export type BeltSearchResult = {
  matches: BeltMatch[];
  next: "offer-belt" | "offer-partial" | "single-items";
  message: string;
  publicUnavailable: boolean;
};

const STOP_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
]);

const SOURCE_ORDER: Record<BeltSource, number> = {
  saved: 0,
  imported: 1,
  public: 2,
};

function comparePlain(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeWords(text: string): string[] {
  const parts =
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const words: string[] = [];
  for (const part of parts) {
    if (part.length === 0 || STOP_WORDS.has(part)) continue;
    const stemmed =
      part.length > 3 && part.endsWith("s") && !part.endsWith("ss")
        ? part.slice(0, -1)
        : part;
    words.push(stemmed);
  }
  return words;
}

function beltTextWordSets(entry: IndexEntry): ReadonlySet<string>[] {
  const texts: string[] = [];
  if (entry.tasks !== undefined) {
    for (const task of entry.tasks.value) {
      texts.push(taskText(task));
    }
  }
  if (entry.useCases !== undefined) {
    for (const useCase of entry.useCases.value) {
      texts.push(useCase);
    }
  }
  texts.push(entry.name);
  if (entry.description !== undefined) {
    texts.push(entry.description);
  }
  return texts.map((text) => new Set(normalizeWords(text)));
}

/**
 * Rank saved, imported and public belts for a job's needs.
 *
 * Covers the job: needs are the short tasks in the job. A need is matched when
 * all its words occur in ONE of the belt's texts: a task (taskText), a use
 * case, the name, or the description. A belt covers the job when every need is
 * matched. A partial match has at least one.
 *
 * Entries whose kind.value is not "belt" are ignored. Starter belts are
 * treated as ordinary public belts with no special rank, label or trust.
 */
export function rankBelts(
  needs: readonly string[],
  belts: readonly BeltCandidate[],
): BeltMatch[] {
  const activeNeeds: { raw: string; words: string[] }[] = [];
  const seenNeeds = new Set<string>();
  for (const need of needs) {
    if (seenNeeds.has(need)) continue;
    seenNeeds.add(need);
    const words = normalizeWords(need);
    if (words.length > 0) {
      activeNeeds.push({ raw: need, words });
    }
  }
  if (activeNeeds.length === 0) return [];

  const matches: BeltMatch[] = [];
  for (const candidate of belts) {
    if (candidate.entry.kind.value !== "belt") continue;
    const wordSets = beltTextWordSets(candidate.entry);
    const matched: string[] = [];
    const missing: string[] = [];

    for (const need of activeNeeds) {
      const hit = wordSets.some((set) => need.words.every((w) => set.has(w)));
      if (hit) {
        matched.push(need.raw);
      } else {
        missing.push(need.raw);
      }
    }

    if (matched.length === 0) continue;
    matches.push({
      candidate,
      covers: missing.length === 0,
      matched,
      missing,
    });
  }

  matches.sort((a, b) => {
    if (a.covers !== b.covers) return a.covers ? -1 : 1;
    const sourceDiff =
      SOURCE_ORDER[a.candidate.source] - SOURCE_ORDER[b.candidate.source];
    if (sourceDiff !== 0) return sourceDiff;
    const countDiff = b.matched.length - a.matched.length;
    if (countDiff !== 0) return countDiff;
    const nameDiff = comparePlain(
      a.candidate.entry.name,
      b.candidate.entry.name,
    );
    if (nameDiff !== 0) return nameDiff;
    return comparePlain(a.candidate.entry.id, b.candidate.entry.id);
  });

  return matches;
}

/**
 * Search local (saved and imported) belts and public belts for a job.
 *
 * A failing local() call rejects. A failing publicBelts() call sets
 * publicUnavailable to true and keeps local results. Nothing here downloads,
 * approves or loads belts.
 */
export async function searchBelts(o: {
  needs: readonly string[];
  local(): Promise<readonly BeltCandidate[]>;
  publicBelts(): Promise<readonly IndexEntry[]>;
}): Promise<BeltSearchResult> {
  const needs = [...o.needs];
  const localBelts = (await o.local()).map((candidate) =>
    structuredClone(candidate),
  );

  let publicUnavailable = false;
  let publicEntries: readonly IndexEntry[] = [];
  try {
    publicEntries = await o.publicBelts();
  } catch {
    publicUnavailable = true;
  }

  const candidates: BeltCandidate[] = [
    ...localBelts,
    ...publicEntries.map((entry): BeltCandidate => ({
      source: "public",
      entry,
    })),
  ];

  const matches = rankBelts(needs, candidates);

  if (matches.length === 0) {
    return {
      matches,
      next: "single-items",
      message: publicUnavailable
        ? "No belt fits this job in saved or imported belts, and public belts are unavailable. Single items come next."
        : "No belt fits this job. Single items come next.",
      publicUnavailable,
    };
  }

  const top = matches[0]!;
  if (top.covers) {
    const coveringCount = matches.filter((m) => m.covers).length;
    return {
      matches,
      next: "offer-belt",
      message: publicUnavailable
        ? `Found ${coveringCount} matching ${coveringCount === 1 ? "belt" : "belts"} covering the job. Public belts are unavailable.`
        : `Found ${coveringCount} matching ${coveringCount === 1 ? "belt" : "belts"} covering the job.`,
      publicUnavailable,
    };
  }

  return {
    matches,
    next: "offer-partial",
    message: publicUnavailable
      ? `No belt covers every need. Top saved-first match "${top.candidate.entry.name}" is missing: ${top.missing.join(", ")}. Public belts are unavailable.`
      : `No belt covers every need. Top saved-first match "${top.candidate.entry.name}" is missing: ${top.missing.join(", ")}.`,
    publicUnavailable,
  };
}
