/** Read-only summary explaining trust coverage listings versus distinct skills. */

import type { TrustWarning } from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  previewTrustCoverage,
  type TrustCoverageEntry,
  type TrustCoverageListing,
  type TrustCoveragePreview,
} from "./trust-coverage-preview.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export type SkillScopeCoverage = "all" | "some" | "none";

export type TrustCoverageSkillGroup = {
  readonly skillId: string;
  readonly skillName: string;
  readonly displayNames: readonly string[];
  readonly hasSharedDisplayName: boolean;
  readonly repo: string;
  readonly path: string;
  readonly listingCount: number;
  readonly withinScopeCount: number;
  readonly withinScopeUnpausedCount: number;
  readonly withinScopePausedCount: number;
  readonly outsideScopeCount: number;
  readonly outsideScopeUnpausedCount: number;
  readonly outsideScopePausedCount: number;
  readonly pausedCount: number;
  readonly scopeCoverage: SkillScopeCoverage;
  readonly allPaused: boolean;
  readonly hasMultipleListings: boolean;
  readonly sources: readonly string[];
  readonly matchedSources: readonly string[];
  readonly versions: readonly string[];
  readonly pausedVersions: readonly string[];
  readonly withinScopePausedVersions: readonly string[];
  readonly outsideScopePausedVersions: readonly string[];
  readonly coveredVersions: readonly string[];
  readonly outsideScopeVersions: readonly string[];
  readonly hasUnknownProvider: boolean;
  readonly entries: readonly TrustCoverageEntry[];
  readonly explanation: string;
};

export type TrustCoverageUniqueSkillCounts = {
  readonly totalListings: number;
  readonly withinScopeListings: number;
  readonly coveredListings: number;
  readonly coveredPausedListings: number;
  readonly outsideScopeListings: number;
  readonly outsideScopePausedListings: number;
  readonly pausedListings: number;
  readonly distinctSkills: number;
  readonly allInScopeSkills: number;
  readonly someInScopeSkills: number;
  readonly noneInScopeSkills: number;
  readonly skillsWithMultipleListings: number;
  readonly skillsWithPausedVersions: number;
  readonly entirelyPausedSkills: number;
  readonly duplicateListingGap: number;
  readonly withinScopeListingGap: number;
  readonly sharedDisplayNameSkills: number;
  readonly unknownProviderSkills: number;
  readonly allPaused: boolean;
};

export type TrustCoverageUniqueSkills = {
  readonly preview: TrustCoveragePreview;
  readonly proposal: ProposedTrustSelection;
  readonly warning: TrustWarning;
  readonly readOnlyNote: string;
  readonly pausedNote: string;
  readonly differenceNote: string;
  readonly skills: readonly TrustCoverageSkillGroup[];
  readonly counts: TrustCoverageUniqueSkillCounts;
};

const READ_ONLY_NOTE =
  "Read-only summary derived from the trust coverage preview. No trust has been saved, no loads have been approved, and no providers have been contacted.";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function uniquePreserve(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return Object.freeze(out);
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function normalizedDisplayName(name: string): string {
  return name.trim().toLowerCase();
}

function buildDifferenceNote(counts: {
  totalListings: number;
  distinctSkills: number;
  withinScopeListings: number;
  coveredListings: number;
  pausedListings: number;
  allInScopeSkills: number;
  someInScopeSkills: number;
  allPaused: boolean;
}): string {
  if (counts.totalListings === 0) {
    return "No listings were evaluated, so there are 0 distinct skills.";
  }
  const touchedSkills = counts.allInScopeSkills + counts.someInScopeSkills;
  const base = `${plural(counts.totalListings, "listing", "listings")} represent ${plural(counts.distinctSkills, "distinct skill", "distinct skills")} by stable skill identity.`;
  const scopePart = `Within-scope listings: ${counts.withinScopeListings} (covering ${plural(touchedSkills, "distinct skill", "distinct skills")}: ${counts.allInScopeSkills} with all listings in scope, ${counts.someInScopeSkills} with some listings in scope; ${counts.coveredListings} unpaused).`;
  if (counts.allPaused) {
    return `${base} ${scopePart} Every listing in this selection is paused by a failed security scan (0 unpaused).`;
  }
  if (counts.pausedListings > 0) {
    return `${base} ${scopePart} ${plural(counts.pausedListings, "listing remains", "listings remain")} paused by a failed security scan.`;
  }
  return `${base} ${scopePart}`;
}

function buildSkillExplanation(group: {
  scopeCoverage: SkillScopeCoverage;
  listingCount: number;
  withinScopeCount: number;
  pausedVersions: readonly string[];
  allPaused: boolean;
  hasSharedDisplayName: boolean;
}): string {
  const parts: string[] = [];
  if (group.scopeCoverage === "all") {
    parts.push(
      group.listingCount === 1
        ? "Its listing falls within the proposed scope."
        : `All ${group.listingCount} listings fall within the proposed scope.`,
    );
  } else if (group.scopeCoverage === "none") {
    parts.push(
      group.listingCount === 1
        ? "Its listing falls outside the proposed scope."
        : `None of its ${group.listingCount} listings fall within the proposed scope.`,
    );
  } else {
    parts.push(
      `${group.withinScopeCount} of ${group.listingCount} listings fall within the proposed scope.`,
    );
  }

  if (group.allPaused) {
    parts.push(
      `All listings are paused (versions: ${group.pausedVersions.map(cleanText).join(", ")}); coverage alone cannot clear a paused item.`,
    );
  } else if (group.pausedVersions.length > 0) {
    parts.push(
      `Listed versions that would still pause: ${group.pausedVersions.map(cleanText).join(", ")}.`,
    );
  } else {
    parts.push("No listed versions are paused.");
  }

  if (group.hasSharedDisplayName) {
    parts.push(
      "Another distinct skill shares this display name; grouping uses stable skill identity instead.",
    );
  }

  return parts.join(" ");
}

/**
 * Consume the existing trust coverage preview and group entries by stable skill identity
 * to explain how many listings versus distinct skills a trust proposal covers.
 */
export function groupTrustCoverageByUniqueSkill(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): TrustCoverageUniqueSkills {
  const preview = previewTrustCoverage(proposal, listings);
  const grouped = new Map<string, TrustCoverageEntry[]>();

  for (const entry of preview.items) {
    const key = entry.listing.skillId;
    const bucket = grouped.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      grouped.set(key, [entry]);
    }
  }

  const skillIdsByDisplayName = new Map<string, Set<string>>();
  for (const [skillId, entries] of grouped) {
    for (const entry of entries) {
      const normalized = normalizedDisplayName(entry.listing.skillName);
      const ids = skillIdsByDisplayName.get(normalized);
      if (ids) {
        ids.add(skillId);
      } else {
        skillIdsByDisplayName.set(normalized, new Set([skillId]));
      }
    }
  }

  const skills: TrustCoverageSkillGroup[] = [];
  for (const [skillId, rawEntries] of grouped) {
    const entries = Object.freeze([...rawEntries]);
    const first = entries[0]!.listing;
    const displayNames = uniquePreserve(
      entries.map((entry) => entry.listing.skillName),
    );
    const hasSharedDisplayName = displayNames.some(
      (name) =>
        (skillIdsByDisplayName.get(normalizedDisplayName(name))?.size ?? 0) > 1,
    );

    const withinScopeEntries = entries.filter((entry) => entry.withinScope);
    const outsideScopeEntries = entries.filter((entry) => !entry.withinScope);
    const pausedEntries = entries.filter((entry) => entry.paused);
    const withinScopeUnpausedEntries = withinScopeEntries.filter(
      (entry) => !entry.paused,
    );
    const withinScopePausedEntries = withinScopeEntries.filter(
      (entry) => entry.paused,
    );
    const outsideScopeUnpausedEntries = outsideScopeEntries.filter(
      (entry) => !entry.paused,
    );
    const outsideScopePausedEntries = outsideScopeEntries.filter(
      (entry) => entry.paused,
    );

    let scopeCoverage: SkillScopeCoverage;
    if (withinScopeEntries.length === entries.length) {
      scopeCoverage = "all";
    } else if (withinScopeEntries.length === 0) {
      scopeCoverage = "none";
    } else {
      scopeCoverage = "some";
    }

    const sources = uniquePreserve(
      entries.flatMap((entry) => entry.listing.sources),
    );
    const matchedSources = uniquePreserve(
      entries.flatMap((entry) => entry.matchedSources),
    );
    const versions = uniquePreserve(
      entries.map((entry) => entry.listing.version),
    );
    const pausedVersions = uniquePreserve(
      pausedEntries.map((entry) => entry.listing.version),
    );
    const withinScopePausedVersions = uniquePreserve(
      withinScopePausedEntries.map((entry) => entry.listing.version),
    );
    const outsideScopePausedVersions = uniquePreserve(
      outsideScopePausedEntries.map((entry) => entry.listing.version),
    );
    const coveredVersions = uniquePreserve(
      withinScopeUnpausedEntries.map((entry) => entry.listing.version),
    );
    const outsideScopeVersions = uniquePreserve(
      outsideScopeUnpausedEntries.map((entry) => entry.listing.version),
    );
    const allPaused =
      entries.length > 0 && pausedEntries.length === entries.length;
    const hasUnknownProvider = entries.some(
      (entry) => entry.providerIdentity === "unknown",
    );

    skills.push(
      Object.freeze({
        skillId,
        skillName: first.skillName,
        displayNames,
        hasSharedDisplayName,
        repo: first.repo,
        path: first.path,
        listingCount: entries.length,
        withinScopeCount: withinScopeEntries.length,
        withinScopeUnpausedCount: withinScopeUnpausedEntries.length,
        withinScopePausedCount: withinScopePausedEntries.length,
        outsideScopeCount: outsideScopeEntries.length,
        outsideScopeUnpausedCount: outsideScopeUnpausedEntries.length,
        outsideScopePausedCount: outsideScopePausedEntries.length,
        pausedCount: pausedEntries.length,
        scopeCoverage,
        allPaused,
        hasMultipleListings: entries.length > 1,
        sources,
        matchedSources,
        versions,
        pausedVersions,
        withinScopePausedVersions,
        outsideScopePausedVersions,
        coveredVersions,
        outsideScopeVersions,
        hasUnknownProvider,
        entries,
        explanation: buildSkillExplanation({
          scopeCoverage,
          listingCount: entries.length,
          withinScopeCount: withinScopeEntries.length,
          pausedVersions,
          allPaused,
          hasSharedDisplayName,
        }),
      }),
    );
  }

  const frozenSkills = Object.freeze(skills);
  const totalListings = preview.counts.total;
  const coveredListings = preview.counts.covered;
  const coveredPausedListings = preview.counts.coveredPaused;
  const withinScopeListings = coveredListings + coveredPausedListings;
  const outsideScopeListings = preview.counts.outsideScope;
  const outsideScopePausedListings = preview.counts.outsideScopePaused;
  const pausedListings = coveredPausedListings + outsideScopePausedListings;
  const distinctSkills = frozenSkills.length;
  const allInScopeSkills = frozenSkills.filter(
    (skill) => skill.scopeCoverage === "all",
  ).length;
  const someInScopeSkills = frozenSkills.filter(
    (skill) => skill.scopeCoverage === "some",
  ).length;
  const noneInScopeSkills = frozenSkills.filter(
    (skill) => skill.scopeCoverage === "none",
  ).length;
  const allPaused = totalListings > 0 && pausedListings === totalListings;

  const counts: TrustCoverageUniqueSkillCounts = Object.freeze({
    totalListings,
    withinScopeListings,
    coveredListings,
    coveredPausedListings,
    outsideScopeListings,
    outsideScopePausedListings,
    pausedListings,
    distinctSkills,
    allInScopeSkills,
    someInScopeSkills,
    noneInScopeSkills,
    skillsWithMultipleListings: frozenSkills.filter(
      (skill) => skill.hasMultipleListings,
    ).length,
    skillsWithPausedVersions: frozenSkills.filter(
      (skill) => skill.pausedCount > 0,
    ).length,
    entirelyPausedSkills: frozenSkills.filter((skill) => skill.allPaused)
      .length,
    duplicateListingGap: totalListings - distinctSkills,
    withinScopeListingGap:
      withinScopeListings - (allInScopeSkills + someInScopeSkills),
    sharedDisplayNameSkills: frozenSkills.filter(
      (skill) => skill.hasSharedDisplayName,
    ).length,
    unknownProviderSkills: frozenSkills.filter(
      (skill) => skill.hasUnknownProvider,
    ).length,
    allPaused,
  });

  return Object.freeze({
    preview,
    proposal: preview.proposal,
    warning: preview.warning,
    readOnlyNote: READ_ONLY_NOTE,
    pausedNote: preview.pausedNote,
    differenceNote: buildDifferenceNote(counts),
    skills: frozenSkills,
    counts,
  });
}

function warningNode(warning: TrustWarning): ViewNode {
  if (warning.level === "none" || warning.text === null) {
    return el("p", {}, "Skill trust has no extra scope warning.");
  }
  if (warning.level === "confirm") {
    return el("p", {}, el("strong", {}, warning.text));
  }
  return el("p", { class: "error" }, el("strong", {}, warning.text));
}

function formatList(values: readonly string[], emptyText: string): string {
  return values.length === 0 ? emptyText : values.map(cleanText).join(", ");
}

function renderSkillEntry(entry: TrustCoverageEntry): ViewNode {
  const { listing } = entry;
  const status = entry.paused
    ? entry.withinScope
      ? "Within scope (paused)"
      : "Outside scope (paused)"
    : entry.withinScope
      ? "Within scope"
      : "Outside scope";
  return el(
    "li",
    {},
    `[${status}] listing `,
    cleanText(listing.listingId),
    " · version ",
    cleanText(listing.version),
    " · sources: ",
    formatList(listing.sources, "no source attribution"),
    ". ",
    entry.explanation,
  );
}

function renderSkillGroup(skill: TrustCoverageSkillGroup): ViewNode {
  const badges: string[] = [];
  if (skill.scopeCoverage === "all") badges.push("All listings in scope");
  else if (skill.scopeCoverage === "some")
    badges.push("Some listings in scope");
  else badges.push("No listings in scope");

  if (skill.allPaused) badges.push("All listings paused");
  else if (skill.pausedVersions.length > 0) badges.push("Paused versions");

  if (skill.hasMultipleListings) {
    badges.push(`${skill.listingCount} listings`);
  }
  if (skill.hasSharedDisplayName) {
    badges.push("Shared display name");
  }
  if (skill.hasUnknownProvider) {
    badges.push("Unknown provider");
  }

  return el(
    "section",
    {
      "aria-label": `${cleanText(skill.skillName)} (${cleanText(skill.skillId)})`,
    },
    el(
      "h4",
      {},
      cleanText(skill.skillName),
      ` [${badges.join(" · ")}] — `,
      cleanText(skill.repo),
      " / ",
      cleanText(skill.path),
    ),
    el(
      "p",
      {},
      "Skill identity: ",
      cleanText(skill.skillId),
      " · sources: ",
      formatList(skill.sources, "no source attribution"),
      " · listed versions that would still pause: ",
      formatList(skill.pausedVersions, "none"),
      ". ",
      skill.explanation,
    ),
    el("ul", {}, ...skill.entries.map(renderSkillEntry)),
  );
}

function renderCoverageSection(
  heading: string,
  emptyText: string,
  skills: readonly TrustCoverageSkillGroup[],
): ViewNode {
  return el(
    "section",
    { "aria-label": heading },
    el("h3", {}, heading),
    ...(skills.length === 0
      ? [el("p", {}, emptyText)]
      : skills.map(renderSkillGroup)),
  );
}

/**
 * Render a read-only, accessible view explaining how many listings a trust proposal
 * covers versus how many distinct skills they represent.
 */
export function trustCoverageUniqueSkillsView(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): PickerView {
  const result = groupTrustCoverageByUniqueSkill(proposal, listings);
  const { counts } = result;

  const allInScope = result.skills.filter(
    (skill) => skill.scopeCoverage === "all",
  );
  const someInScope = result.skills.filter(
    (skill) => skill.scopeCoverage === "some",
  );
  const noneInScope = result.skills.filter(
    (skill) => skill.scopeCoverage === "none",
  );

  const body: ViewNode[] = [
    el("h2", {}, "Trust coverage: listings vs. distinct skills"),
    el("p", {}, result.readOnlyNote),
    el(
      "p",
      {},
      "Proposed scope: ",
      el("strong", {}, result.proposal.scope),
      " — ",
      cleanText(result.proposal.subjectName),
      " (",
      cleanText(result.proposal.subjectId),
      ")",
    ),
    warningNode(result.warning),
    el("p", {}, el("strong", {}, result.pausedNote)),
    el("p", {}, result.differenceNote),
    el(
      "section",
      { "aria-label": "Listings vs. distinct skills summary" },
      el("h3", {}, "Summary"),
      el(
        "ul",
        {},
        el("li", {}, `Listings evaluated: ${counts.totalListings}`),
        el("li", {}, `Distinct skills: ${counts.distinctSkills}`),
        el(
          "li",
          {},
          `Extra listings for already-seen skills: ${counts.duplicateListingGap}`,
        ),
        el(
          "li",
          {},
          `Within-scope listings: ${counts.withinScopeListings} (${counts.coveredListings} unpaused, ${counts.coveredPausedListings} paused)`,
        ),
        el(
          "li",
          {},
          `Outside-scope listings: ${counts.outsideScopeListings + counts.outsideScopePausedListings} (${counts.outsideScopeListings} unpaused, ${counts.outsideScopePausedListings} paused)`,
        ),
        el(
          "li",
          {},
          `Distinct skills by scope: ${counts.allInScopeSkills} all, ${counts.someInScopeSkills} some, ${counts.noneInScopeSkills} none`,
        ),
        el(
          "li",
          {},
          `Skills with paused versions: ${counts.skillsWithPausedVersions} (${counts.entirelyPausedSkills} with all listings paused)`,
        ),
        el(
          "li",
          {},
          `Skills sharing a display name with another skill: ${counts.sharedDisplayNameSkills}`,
        ),
      ),
    ),
    ...(result.skills.length === 0
      ? [el("p", {}, "No listings to group.")]
      : [
          renderCoverageSection(
            "All listings within scope",
            "No distinct skills have all of their listings within this scope.",
            allInScope,
          ),
          renderCoverageSection(
            "Some listings within scope",
            "No distinct skills have only some of their listings within this scope.",
            someInScope,
          ),
          renderCoverageSection(
            "No listings within scope",
            "No distinct skills have all of their listings outside this scope.",
            noneInScope,
          ),
        ]),
  ];

  return {
    title: "Trust coverage: listings vs. distinct skills",
    body,
    announcement: `Read-only summary: ${plural(counts.totalListings, "listing", "listings")} represent ${plural(counts.distinctSkills, "distinct skill", "distinct skills")}; ${counts.pausedListings} paused. No trust has been saved.`,
  };
}
