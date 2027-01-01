import type { BeltSearchResult, BeltSource } from "./belt-search.ts";
import { taskText } from "./index-entry.ts";

export type CoverageMember = {
  rank: number;
  id: string;
  name: string;
  version?: string;
  source: BeltSource;
  covers: boolean;
  advertisedTaskCount: number;
  distinctTaskCount: number;
};

export type CoverageGroup = {
  key: string;
  covers: boolean;
  matched: string[];
  missing: string[];
  members: CoverageMember[];
  summary: string;
};

export type RedundantNeedsExplanation = {
  hasCompleteMatch: boolean;
  next: BeltSearchResult["next"];
  publicUnavailable: boolean;
  originalMessage: string;
  originalMatchCount: number;
  groupedMemberCount: number;
  groups: CoverageGroup[];
  explanation: string;
  lines: string[];
};

function comparePlain(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dedupePreservingOrder(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function canonicalSorted(items: readonly string[]): string[] {
  return [...dedupePreservingOrder(items)].sort(comparePlain);
}

function normalizeTaskLabel(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");
}

function countTaskLabels(
  tasks: BeltSearchResult["matches"][number]["candidate"]["entry"]["tasks"],
): { advertisedTaskCount: number; distinctTaskCount: number } {
  if (tasks === undefined) {
    return { advertisedTaskCount: 0, distinctTaskCount: 0 };
  }
  const seen = new Set<string>();
  for (const task of tasks.value) {
    seen.add(normalizeTaskLabel(taskText(task)));
  }
  return {
    advertisedTaskCount: tasks.value.length,
    distinctTaskCount: seen.size,
  };
}

function sourceLabel(source: BeltSource): string {
  switch (source) {
    case "saved":
      return "saved";
    case "imported":
      return "imported";
    case "public":
      return "public";
  }
}

function formatTaskCount(member: CoverageMember): string {
  const unit = member.advertisedTaskCount === 1 ? "task" : "tasks";
  if (member.distinctTaskCount !== member.advertisedTaskCount) {
    return `${member.advertisedTaskCount} advertised ${unit}, ${member.distinctTaskCount} distinct`;
  }
  return `${member.advertisedTaskCount} advertised ${unit}`;
}

function formatMember(member: CoverageMember): string {
  const versionPart =
    member.version !== undefined ? `, v${member.version}` : "";
  return `#${member.rank} ${sourceLabel(member.source)} "${member.name}" (${member.id}${versionPart}, ${formatTaskCount(member)})`;
}

function formatGroupSummary(group: Omit<CoverageGroup, "summary">): string {
  const kind = group.covers ? "Complete coverage" : "Partial coverage";
  const matchedText =
    group.matched.length > 0 ? group.matched.join(", ") : "none";
  const missingText =
    group.missing.length > 0 ? group.missing.join(", ") : "none";
  const membersText = group.members.map(formatMember).join("; ");
  return `${kind} (matched: ${matchedText}; uncovered: ${missingText}): ${membersText}.`;
}

function buildExplanation(
  result: BeltSearchResult,
  groups: readonly CoverageGroup[],
  hasCompleteMatch: boolean,
): string {
  const availability = result.publicUnavailable
    ? " Public belts are unavailable."
    : "";

  if (result.matches.length === 0) {
    return `No complete match exists. No candidate belts matched the job needs; keeping fallback next step "${result.next}".${availability}`;
  }

  const top = result.matches[0]!;
  if (hasCompleteMatch) {
    const completeGroup = groups.find((group) => group.covers)!;
    const topMember = completeGroup.members[0]!;
    const hasLaterAlternative = completeGroup.members.length > 1;
    const hasMoreAdvertisedLater = completeGroup.members
      .slice(1)
      .some(
        (member) => member.advertisedTaskCount > topMember.advertisedTaskCount,
      );

    if (top.candidate.source === "saved" && hasLaterAlternative) {
      const taskNote = hasMoreAdvertisedLater
        ? " Alternatives that advertise more or repeated task labels do not outrank a saved belt with equivalent coverage."
        : " Extra or repeated task labels do not change coverage ranking.";
      return `Complete match exists. Saved belt "${topMember.name}" (${topMember.id}) ranks first because it covers every requested need and saved belts precede imported and public belts.${taskNote}${availability}`;
    }

    if (top.candidate.source === "imported" && hasLaterAlternative) {
      return `Complete match exists. Imported belt "${topMember.name}" (${topMember.id}) ranks first because it covers every requested need and imported belts precede public belts. Extra or repeated task labels do not change coverage ranking.${availability}`;
    }

    return `Complete match exists. "${topMember.name}" (${topMember.id}, ${sourceLabel(topMember.source)}) ranks first because it covers every requested need; ranking follows coverage and origin order (saved, imported, public), not advertised task count.${availability}`;
  }

  const groupWord = groups.length === 1 ? "group" : "groups";
  return `No complete match exists. Grouped ${result.matches.length} partial ${result.matches.length === 1 ? "match" : "matches"} into ${groups.length} distinct coverage ${groupWord} with uncovered needs shown once per group. Origin order (saved, imported, public) still precedes matched-need count.${availability}`;
}

/**
 * Explain existing belt search results by grouping candidates with equivalent
 * need coverage in original rank order, without modifying ranking, trust, or
 * fallback behavior.
 */
export function explainBeltSearchRedundantNeeds(
  result: BeltSearchResult,
): RedundantNeedsExplanation {
  const hasCompleteMatch = result.matches.some((match) => match.covers);
  const groupOrder: string[] = [];
  const groupsByKey = new Map<string, Omit<CoverageGroup, "summary">>();

  for (let index = 0; index < result.matches.length; index++) {
    const match = result.matches[index]!;
    const matched = dedupePreservingOrder(match.matched);
    const missing = dedupePreservingOrder(match.missing);
    const key = JSON.stringify([
      match.covers,
      canonicalSorted(matched),
      canonicalSorted(missing),
    ]);

    const { advertisedTaskCount, distinctTaskCount } = countTaskLabels(
      match.candidate.entry.tasks,
    );
    const member: CoverageMember = {
      rank: index + 1,
      id: match.candidate.entry.id,
      name: match.candidate.entry.name,
      ...(match.candidate.entry.version !== undefined
        ? { version: match.candidate.entry.version }
        : {}),
      source: match.candidate.source,
      covers: match.covers,
      advertisedTaskCount,
      distinctTaskCount,
    };

    const existing = groupsByKey.get(key);
    if (existing !== undefined) {
      existing.members.push(member);
    } else {
      groupOrder.push(key);
      groupsByKey.set(key, {
        key,
        covers: match.covers,
        matched,
        missing,
        members: [member],
      });
    }
  }

  const groups: CoverageGroup[] = groupOrder.map((key) => {
    const base = groupsByKey.get(key)!;
    return {
      ...base,
      summary: formatGroupSummary(base),
    };
  });

  const groupedMemberCount = groups.reduce(
    (sum, group) => sum + group.members.length,
    0,
  );
  const explanation = buildExplanation(result, groups, hasCompleteMatch);

  return {
    hasCompleteMatch,
    next: result.next,
    publicUnavailable: result.publicUnavailable,
    originalMessage: result.message,
    originalMatchCount: result.matches.length,
    groupedMemberCount,
    groups,
    explanation,
    lines: [explanation, ...groups.map((group) => group.summary)],
  };
}
