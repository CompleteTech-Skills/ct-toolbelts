/** Read-only side-by-side comparison of skill, provider, and source trust coverage. */

import type { TrustLevel, TrustWarning } from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  previewTrustCoverage,
  type TrustCoverageEntry,
  type TrustCoverageListing,
  type TrustCoveragePreview,
  type TrustCoverageProviderIdentity,
} from "./trust-coverage-preview.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export type TrustScopeSideBySideProposals = {
  readonly skill: ProposedTrustSelection;
  readonly provider: ProposedTrustSelection;
  readonly source: ProposedTrustSelection;
};

export type TrustScopeComparisonCategory =
  "skill-only" | "provider-only" | "source-only" | "shared" | "none";

export type TrustScopeSideBySideItem = {
  readonly listingId: string;
  readonly listing: TrustCoverageListing;
  readonly coveredByScopes: readonly TrustLevel[];
  readonly category: TrustScopeComparisonCategory;
  readonly paused: boolean;
  readonly providerIdentity: TrustCoverageProviderIdentity;
  readonly multipleSources: boolean;
  readonly entries: {
    readonly skill: TrustCoverageEntry;
    readonly provider: TrustCoverageEntry;
    readonly source: TrustCoverageEntry;
  };
};

export type TrustScopeBucketCounts = {
  readonly skillOnly: number;
  readonly providerOnly: number;
  readonly sourceOnly: number;
  readonly shared: number;
  readonly none: number;
};

export type TrustScopeBucketItems = {
  readonly skillOnly: readonly TrustScopeSideBySideItem[];
  readonly providerOnly: readonly TrustScopeSideBySideItem[];
  readonly sourceOnly: readonly TrustScopeSideBySideItem[];
  readonly shared: readonly TrustScopeSideBySideItem[];
  readonly none: readonly TrustScopeSideBySideItem[];
};

export type TrustScopeSideBySideCounts = {
  readonly total: number;
  readonly ordinary: TrustScopeBucketCounts;
  readonly paused: TrustScopeBucketCounts;
  readonly pausedTotal: number;
  readonly multipleSources: number;
  readonly unknownProvider: number;
};

export type TrustScopeSideBySideComparison = {
  readonly readOnlyNote: string;
  readonly pausedNote: string;
  readonly warnings: {
    readonly skill: TrustWarning;
    readonly provider: TrustWarning;
    readonly source: TrustWarning;
  };
  readonly previews: {
    readonly skill: TrustCoveragePreview;
    readonly provider: TrustCoveragePreview;
    readonly source: TrustCoveragePreview;
  };
  readonly items: readonly TrustScopeSideBySideItem[];
  readonly ordinary: TrustScopeBucketItems;
  readonly paused: TrustScopeBucketItems;
  readonly counts: TrustScopeSideBySideCounts;
};

const SCOPE_ORDER: readonly TrustLevel[] = ["skill", "provider", "source"];

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertProposalSlot(
  proposals: TrustScopeSideBySideProposals,
  scope: TrustLevel,
): ProposedTrustSelection {
  const proposal = proposals[scope];
  if (
    proposal === null ||
    typeof proposal !== "object" ||
    Array.isArray(proposal)
  ) {
    throw new TypeError(
      `Trust scope comparison requires a ${scope} proposal object`,
    );
  }
  if (proposal.scope !== scope) {
    throw new TypeError(
      `Trust scope comparison ${scope} proposal must have scope "${scope}"`,
    );
  }
  return proposal;
}

function categoryFor(
  coveredByScopes: readonly TrustLevel[],
): TrustScopeComparisonCategory {
  if (coveredByScopes.length === 0) return "none";
  if (coveredByScopes.length > 1) return "shared";
  const only = coveredByScopes[0];
  if (only === "skill") return "skill-only";
  if (only === "provider") return "provider-only";
  return "source-only";
}

function toBuckets(
  items: readonly TrustScopeSideBySideItem[],
): TrustScopeBucketItems {
  return Object.freeze({
    skillOnly: Object.freeze(
      items.filter((item) => item.category === "skill-only"),
    ),
    providerOnly: Object.freeze(
      items.filter((item) => item.category === "provider-only"),
    ),
    sourceOnly: Object.freeze(
      items.filter((item) => item.category === "source-only"),
    ),
    shared: Object.freeze(items.filter((item) => item.category === "shared")),
    none: Object.freeze(items.filter((item) => item.category === "none")),
  });
}

function bucketCounts(buckets: TrustScopeBucketItems): TrustScopeBucketCounts {
  return Object.freeze({
    skillOnly: buckets.skillOnly.length,
    providerOnly: buckets.providerOnly.length,
    sourceOnly: buckets.sourceOnly.length,
    shared: buckets.shared.length,
    none: buckets.none.length,
  });
}

/** Compose existing coverage previews for skill, provider, and source scopes without changing state. */
export function compareTrustScopesSideBySide(
  proposals: TrustScopeSideBySideProposals,
  listings: readonly TrustCoverageListing[],
): TrustScopeSideBySideComparison {
  if (
    proposals === null ||
    typeof proposals !== "object" ||
    Array.isArray(proposals)
  ) {
    throw new TypeError("Trust scope comparison proposals must be an object");
  }

  const skillProposal = assertProposalSlot(proposals, "skill");
  const providerProposal = assertProposalSlot(proposals, "provider");
  const sourceProposal = assertProposalSlot(proposals, "source");

  const skillPreview = previewTrustCoverage(skillProposal, listings);
  const providerPreview = previewTrustCoverage(providerProposal, listings);
  const sourcePreview = previewTrustCoverage(sourceProposal, listings);

  const byId = {
    skill: new Map(
      skillPreview.items.map((entry) => [entry.listing.listingId, entry]),
    ),
    provider: new Map(
      providerPreview.items.map((entry) => [entry.listing.listingId, entry]),
    ),
    source: new Map(
      sourcePreview.items.map((entry) => [entry.listing.listingId, entry]),
    ),
  };

  const items: TrustScopeSideBySideItem[] = [];
  for (const baseEntry of skillPreview.items) {
    const listingId = baseEntry.listing.listingId;
    const skillEntry = byId.skill.get(listingId)!;
    const providerEntry = byId.provider.get(listingId)!;
    const sourceEntry = byId.source.get(listingId)!;

    const coveredByScopes = SCOPE_ORDER.filter((scope) => {
      if (scope === "skill") return skillEntry.withinScope;
      if (scope === "provider") return providerEntry.withinScope;
      return sourceEntry.withinScope;
    });
    const paused =
      skillEntry.paused || providerEntry.paused || sourceEntry.paused;

    items.push(
      Object.freeze({
        listingId,
        listing: skillEntry.listing,
        coveredByScopes: Object.freeze(coveredByScopes),
        category: categoryFor(coveredByScopes),
        paused,
        providerIdentity: providerEntry.providerIdentity,
        multipleSources: skillEntry.listing.sources.length > 1,
        entries: Object.freeze({
          skill: skillEntry,
          provider: providerEntry,
          source: sourceEntry,
        }),
      }),
    );
  }

  const frozenItems = Object.freeze(items);
  const ordinary = toBuckets(frozenItems.filter((item) => !item.paused));
  const paused = toBuckets(frozenItems.filter((item) => item.paused));

  const counts: TrustScopeSideBySideCounts = Object.freeze({
    total: frozenItems.length,
    ordinary: bucketCounts(ordinary),
    paused: bucketCounts(paused),
    pausedTotal: frozenItems.filter((item) => item.paused).length,
    multipleSources: frozenItems.filter((item) => item.multipleSources).length,
    unknownProvider: frozenItems.filter(
      (item) => item.providerIdentity === "unknown",
    ).length,
  });

  return Object.freeze({
    readOnlyNote: skillPreview.readOnlyNote,
    pausedNote: skillPreview.pausedNote,
    warnings: Object.freeze({
      skill: skillPreview.warning,
      provider: providerPreview.warning,
      source: sourcePreview.warning,
    }),
    previews: Object.freeze({
      skill: skillPreview,
      provider: providerPreview,
      source: sourcePreview,
    }),
    items: frozenItems,
    ordinary,
    paused,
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

function providerLabel(listing: TrustCoverageListing): string {
  const publisher = listing.publisher;
  if (publisher.status !== "official") {
    return publisher.status === "unknown"
      ? "unknown provider"
      : "unofficial publisher";
  }
  const name = publisher.name
    ? `${cleanText(publisher.name)} (${cleanText(publisher.providerId)})`
    : cleanText(publisher.providerId);
  return listing.commitOnDefaultBranch
    ? `verified provider ${name}`
    : `official provider ${name} (not on default branch)`;
}

function scopeLabel(scope: TrustLevel): string {
  if (scope === "skill") return "Skill";
  if (scope === "provider") return "Verified provider";
  return "Source";
}

function renderScopeSummary(
  scope: TrustLevel,
  preview: TrustCoveragePreview,
): ViewNode {
  const { counts, proposal, warning } = preview;
  return el(
    "section",
    { "aria-label": `${scopeLabel(scope)} scope preview` },
    el("h3", {}, `${scopeLabel(scope)} trust`),
    el(
      "p",
      {},
      cleanText(proposal.subjectName),
      " (",
      cleanText(proposal.subjectId),
      ")",
    ),
    warningNode(warning),
    el(
      "ul",
      {},
      el("li", {}, `Covered (not paused): ${counts.covered}`),
      el("li", {}, `Within scope, but paused: ${counts.coveredPaused}`),
      el(
        "li",
        {},
        `Outside scope: ${counts.outsideScope + counts.outsideScopePaused}`,
      ),
      el("li", {}, `Unknown provider identity: ${counts.unknownProvider}`),
    ),
  );
}

function renderItem(item: TrustScopeSideBySideItem): ViewNode {
  const { listing } = item;
  const sourcesText =
    listing.sources.length === 0
      ? "no source attribution"
      : listing.sources.map(cleanText).join(", ");
  const badges: string[] = [];
  if (item.coveredByScopes.length === 0) {
    badges.push("Outside all scopes");
  } else {
    badges.push(`Covered by: ${item.coveredByScopes.join(", ")}`);
  }
  if (item.paused) badges.push("Paused");
  if (item.multipleSources) badges.push("Multiple sources");
  if (item.providerIdentity === "unknown") badges.push("Unknown provider");

  return el(
    "li",
    {},
    el("strong", {}, cleanText(listing.skillName)),
    ` [${badges.join(" · ")}] — listing `,
    cleanText(item.listingId),
    " · ",
    cleanText(listing.repo),
    " / ",
    cleanText(listing.path),
    " (",
    cleanText(listing.skillId),
    ") · ",
    providerLabel(listing),
    " · sources: ",
    sourcesText,
    item.paused
      ? ". Paused by a failed security scan; coverage alone cannot clear a paused item."
      : ".",
  );
}

function renderSection(
  heading: string,
  emptyText: string,
  items: readonly TrustScopeSideBySideItem[],
): ViewNode {
  return el(
    "section",
    { "aria-label": heading },
    el("h3", {}, heading),
    items.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...items.map(renderItem)),
  );
}

/** Render a read-only, accessible side-by-side comparison of the three trust scopes. */
export function trustScopeSideBySideView(
  proposals: TrustScopeSideBySideProposals,
  listings: readonly TrustCoverageListing[],
): PickerView {
  const comparison = compareTrustScopesSideBySide(proposals, listings);
  const { counts, ordinary, paused, previews } = comparison;
  const pausedWithinScopes = [
    ...paused.skillOnly,
    ...paused.providerOnly,
    ...paused.sourceOnly,
    ...paused.shared,
  ];
  const outsideAll = [...ordinary.none, ...paused.none];

  const body: ViewNode[] = [
    el("h2", {}, "Compare trust scopes side by side"),
    el("p", {}, comparison.readOnlyNote),
    el("p", {}, el("strong", {}, comparison.pausedNote)),
    el(
      "div",
      {},
      renderScopeSummary("skill", previews.skill),
      renderScopeSummary("provider", previews.provider),
      renderScopeSummary("source", previews.source),
    ),
    el(
      "section",
      { "aria-label": "Side-by-side summary" },
      el("h3", {}, "Comparison summary"),
      el(
        "ul",
        {},
        el("li", {}, `Shortlist listings: ${counts.total}`),
        el("li", {}, `Unique to skill trust: ${counts.ordinary.skillOnly}`),
        el(
          "li",
          {},
          `Unique to verified provider trust: ${counts.ordinary.providerOnly}`,
        ),
        el("li", {}, `Unique to source trust: ${counts.ordinary.sourceOnly}`),
        el("li", {}, `Covered by several scopes: ${counts.ordinary.shared}`),
        el(
          "li",
          {},
          `Paused items (separate from ordinary): ${counts.pausedTotal}`,
        ),
        el("li", {}, `Multiple source attributions: ${counts.multipleSources}`),
        el("li", {}, `Unknown provider identity: ${counts.unknownProvider}`),
      ),
    ),
    renderSection(
      "Unique to skill trust",
      "No ordinary listings are covered only by skill trust.",
      ordinary.skillOnly,
    ),
    renderSection(
      "Unique to verified provider trust",
      "No ordinary listings are covered only by verified provider trust.",
      ordinary.providerOnly,
    ),
    renderSection(
      "Unique to source trust",
      "No ordinary listings are covered only by source trust.",
      ordinary.sourceOnly,
    ),
    renderSection(
      "Covered by several trust scopes",
      "No ordinary listings are covered by more than one trust scope.",
      ordinary.shared,
    ),
    renderSection(
      "Paused items within trust scopes",
      "No within-scope listings are paused by a failed security scan.",
      pausedWithinScopes,
    ),
    renderSection(
      "Outside all proposed trust scopes",
      "No listings fall outside all three proposed trust scopes.",
      outsideAll,
    ),
  ];

  return {
    title: "Trust scope side-by-side comparison",
    body,
    announcement: `Read-only side-by-side comparison: ${counts.ordinary.skillOnly} skill only, ${counts.ordinary.providerOnly} provider only, ${counts.ordinary.sourceOnly} source only, ${counts.ordinary.shared} shared, ${counts.pausedTotal} paused. No trust has been saved.`,
  };
}
