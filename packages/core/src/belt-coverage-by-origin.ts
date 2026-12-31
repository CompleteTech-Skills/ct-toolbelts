import type { BeltMatch, BeltSearchResult, BeltSource } from "./belt-search.ts";
import type { PublicDataFreshness } from "./offline-belt-discovery.ts";

type RankedBelt = Readonly<{
  /** One-based position in the supplied search result. */
  rank: number;
  source: BeltSource;
  id: string;
  name: string;
  version?: string;
}>;

export type MissingNeedCoverage = {
  need: string;
  firstAlternative: RankedBelt | null;
  /** First match per origin. An incomplete public search cannot rule out a match. */
  byOrigin: {
    saved: RankedBelt | null;
    imported: RankedBelt | null;
    public: RankedBelt | null | "unknown";
  };
};

export type BeltCoverageByOrigin = {
  next: BeltSearchResult["next"];
  reason: "full-match" | "no-matches" | "split-coverage" | "uncovered-needs";
  leadingBelt: RankedBelt | null;
  publicEvidenceIncomplete: boolean;
  missing: MissingNeedCoverage[];
  /** Both lists refer only to the leading partial match's missing needs. */
  absentFromMatches: string[];
  coveredElsewhere: string[];
  explanation: string;
};

function reference(
  { candidate: { source, entry } }: BeltMatch,
  rank: number,
): RankedBelt {
  const { id, name, version } = entry;
  return {
    rank,
    source,
    id,
    name,
    ...(version === undefined ? {} : { version }),
  };
}

function alternatives(
  matches: readonly BeltMatch[],
  incomplete: boolean,
): MissingNeedCoverage[] {
  const gaps = new Map<string, MissingNeedCoverage>();
  for (const need of matches[0].missing) {
    gaps.set(need, {
      need,
      firstAlternative: null,
      byOrigin: { saved: null, imported: null, public: null },
    });
  }

  for (let index = 1; index < matches.length; index++) {
    const match = matches[index];
    const belt = reference(match, index + 1);
    for (const need of match.matched) {
      const gap = gaps.get(need);
      if (!gap) continue;
      gap.firstAlternative ??= belt;
      gap.byOrigin[belt.source] ??= belt;
    }
  }
  if (incomplete) {
    for (const gap of gaps.values()) gap.byOrigin.public ??= "unknown";
  }
  return [...gaps.values()];
}

/**
 * Explain a ranked search without changing its offer. A partial belt can be a
 * starting point for individual items even when other belts match every gap.
 * Empty results contain no need labels, so there are no per-need rows.
 */
export function explainBeltCoverageByOrigin(
  result: BeltSearchResult & { publicData?: PublicDataFreshness },
): BeltCoverageByOrigin {
  const { matches, next, publicData } = result;
  const leading = matches[0];
  const unavailable =
    result.publicUnavailable || publicData?.status === "unavailable";
  const stale = publicData?.status === "stale";
  const publicEvidenceIncomplete = unavailable || stale;
  const missing =
    leading && !leading.covers
      ? alternatives(matches, publicEvidenceIncomplete)
      : [];
  const absentFromMatches: string[] = [];
  const coveredElsewhere: string[] = [];
  for (const { need, firstAlternative } of missing) {
    if (firstAlternative) coveredElsewhere.push(need);
    else absentFromMatches.push(need);
  }

  let reason: BeltCoverageByOrigin["reason"];
  let explanation: string;
  if (!leading) {
    reason = "no-matches";
    explanation =
      "No available belt matched the job. Search for individual items.";
  } else if (leading.covers) {
    reason = "full-match";
    explanation = `The ${leading.candidate.source} belt "${leading.candidate.entry.name}" covers the whole job.`;
  } else {
    reason = absentFromMatches.length ? "uncovered-needs" : "split-coverage";
    explanation = "No single available belt covers the whole job.";
    for (const { need, firstAlternative } of missing) {
      explanation += firstAlternative
        ? ` The first match for "${need}" is the ${firstAlternative.source} belt "${firstAlternative.name}" (rank ${firstAlternative.rank}).`
        : ` No available belt covers "${need}".`;
    }
    explanation += ` Search for individual items to fill the gaps in "${leading.candidate.entry.name}".`;
  }
  if (unavailable) explanation += " Public belts are unavailable.";
  else if (stale) explanation += " Public belt data is stale.";

  return {
    next,
    reason,
    leadingBelt: leading ? reference(leading, 1) : null,
    publicEvidenceIncomplete,
    missing,
    absentFromMatches,
    coveredElsewhere,
    explanation,
  };
}
