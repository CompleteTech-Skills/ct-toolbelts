/** Read-only, hypothetical source removal walkthrough for merged listings. */

import type { TrustWarning } from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  previewTrustCoverage,
  type TrustCoverageEntry,
  type TrustCoverageListing,
  type TrustCoverageProviderIdentity,
} from "./trust-coverage-preview.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export type TrustMergedSourceSurvivalStatus =
  "confirmed-alternative" | "sole-source-loss" | "unattributed";

export type TrustMergedSourceOutcomeCounts = {
  readonly confirmedAlternatives: number;
  readonly soleSourceLosses: number;
  readonly unattributed: number;
};

export type TrustMergedSourceWalkthroughItem = {
  readonly listing: TrustCoverageListing;
  readonly current: TrustCoverageEntry;
  readonly afterRemoval: TrustCoverageEntry;
  readonly currentSources: readonly string[];
  readonly sourcesAfterRemoval: readonly string[];
  readonly survivingCopy: boolean;
  readonly survivalStatus: TrustMergedSourceSurvivalStatus;
  readonly currentlyCoveredBySelectedSource: boolean;
  readonly coveredBySelectedSourceAfterRemoval: boolean;
  readonly paused: boolean;
  readonly providerIdentity: TrustCoverageProviderIdentity;
};

export type TrustMergedSourceWalkthrough = {
  readonly selectedSource: string;
  readonly warning: TrustWarning;
  readonly readOnlyNote: string;
  readonly pausedNote: string;
  readonly items: readonly TrustMergedSourceWalkthroughItem[];
  readonly counts: {
    readonly total: number;
    readonly survivingCopies: number;
    readonly withoutSurvivingCopy: number;
    readonly currentlyCoveredBySelectedSource: number;
    readonly paused: number;
    readonly unknownProvider: number;
  };
  readonly outcomeCounts: TrustMergedSourceOutcomeCounts;
};

const SOURCE_SCOPE = "source";
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertSourceProposal(
  proposal: ProposedTrustSelection,
): asserts proposal is ProposedTrustSelection & { readonly scope: "source" } {
  if (
    proposal === null ||
    typeof proposal !== "object" ||
    Array.isArray(proposal) ||
    proposal.scope !== SOURCE_SCOPE ||
    typeof proposal.reviewId !== "string" ||
    proposal.reviewId.trim() === "" ||
    typeof proposal.subjectId !== "string" ||
    proposal.subjectId.trim() === "" ||
    typeof proposal.subjectName !== "string" ||
    proposal.subjectName.trim() === ""
  ) {
    throw new TypeError("Source walkthrough requires a valid source proposal");
  }
}

/** Compare current listings with the hypothetical result after one source is removed. */
export function trustMergedSourceWalkthrough(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): TrustMergedSourceWalkthrough {
  assertSourceProposal(proposal);
  const currentPreview = previewTrustCoverage(proposal, listings);
  const hypotheticalListings = listings.map((listing) => ({
    ...listing,
    sources: listing.sources.filter((source) => source !== proposal.subjectId),
  }));
  const afterPreview = previewTrustCoverage(proposal, hypotheticalListings);

  const items = Object.freeze(
    currentPreview.items.map((current, index) => {
      const afterRemoval = afterPreview.items[index]!;
      const currentSources = Object.freeze([...current.listing.sources]);
      const sourcesAfterRemoval = Object.freeze([
        ...afterRemoval.listing.sources,
      ]);
      const survivalStatus: TrustMergedSourceSurvivalStatus =
        currentSources.length === 0
          ? "unattributed"
          : sourcesAfterRemoval.length > 0
            ? "confirmed-alternative"
            : "sole-source-loss";
      return Object.freeze({
        listing: current.listing,
        current,
        afterRemoval,
        currentSources,
        sourcesAfterRemoval,
        // Without source attribution, this removal cannot be said to remove a copy.
        survivingCopy:
          currentSources.length === 0 || sourcesAfterRemoval.length > 0,
        survivalStatus,
        currentlyCoveredBySelectedSource: current.matchedSources.includes(
          proposal.subjectId,
        ),
        coveredBySelectedSourceAfterRemoval:
          afterRemoval.matchedSources.includes(proposal.subjectId),
        paused: current.paused || afterRemoval.paused,
        providerIdentity: current.providerIdentity,
      });
    }),
  );

  const outcomeCounts: TrustMergedSourceOutcomeCounts = Object.freeze({
    confirmedAlternatives: items.filter(
      (item) => item.survivalStatus === "confirmed-alternative",
    ).length,
    soleSourceLosses: items.filter(
      (item) => item.survivalStatus === "sole-source-loss",
    ).length,
    unattributed: items.filter((item) => item.survivalStatus === "unattributed")
      .length,
  });

  return Object.freeze({
    selectedSource: proposal.subjectId,
    warning: currentPreview.warning,
    readOnlyNote:
      "Read-only hypothetical review. No trust has been saved or stored, no listing is changed, and no service is contacted.",
    pausedNote: currentPreview.pausedNote,
    items,
    counts: Object.freeze({
      total: items.length,
      survivingCopies: items.filter((item) => item.survivingCopy).length,
      withoutSurvivingCopy: items.filter((item) => !item.survivingCopy).length,
      currentlyCoveredBySelectedSource: items.filter(
        (item) => item.currentlyCoveredBySelectedSource,
      ).length,
      paused: items.filter((item) => item.paused).length,
      unknownProvider: items.filter(
        (item) => item.providerIdentity === "unknown",
      ).length,
    }),
    outcomeCounts,
  });
}

function sourceList(sources: readonly string[]): string {
  return sources.length === 0 ? "none" : sources.map(cleanText).join(", ");
}

function survivalStatusLabel(status: TrustMergedSourceSurvivalStatus): string {
  switch (status) {
    case "confirmed-alternative":
      return "Confirmed alternative source";
    case "sole-source-loss":
      return "Sole-source loss";
    case "unattributed":
      return "Unattributed (unknown outcome)";
  }
}

function survivalStatusDetail(status: TrustMergedSourceSurvivalStatus): string {
  switch (status) {
    case "confirmed-alternative":
      return "At least one attributed source remains after hypothetical removal.";
    case "sole-source-loss":
      return "No attributed source remains after hypothetical removal.";
    case "unattributed":
      return "No source attribution was supplied, so removal outcome is unknown and cannot be treated as a verified alternative.";
  }
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

function renderItem(item: TrustMergedSourceWalkthroughItem): ViewNode {
  const badges = [
    item.survivingCopy ? "Surviving copy" : "No surviving copy",
    survivalStatusLabel(item.survivalStatus),
    item.currentlyCoveredBySelectedSource
      ? "Currently covered by selected source"
      : "Not currently covered by selected source",
    item.coveredBySelectedSourceAfterRemoval
      ? "Covered by selected source after removal"
      : "Not covered by selected source after removal",
  ];
  if (item.paused) badges.push("Paused");
  if (item.providerIdentity === "unknown") {
    badges.push("Unknown provider");
  } else if (item.providerIdentity === "verified-official") {
    badges.push("Verified provider");
  } else if (item.providerIdentity === "official-not-default-branch") {
    badges.push("Official provider, not default branch");
  } else {
    badges.push("Unofficial publisher");
  }

  return el(
    "li",
    {},
    el("strong", {}, cleanText(item.listing.skillName)),
    ` [${badges.join(" · ")}]`,
    el(
      "p",
      {},
      "Identity: ",
      cleanText(item.listing.repo),
      " / ",
      cleanText(item.listing.path),
    ),
    el("p", {}, "Current source set: ", sourceList(item.currentSources)),
    el(
      "p",
      {},
      "Hypothetical source set after removal: ",
      sourceList(item.sourcesAfterRemoval),
    ),
    el("p", {}, survivalStatusDetail(item.survivalStatus)),
    el(
      "p",
      {},
      "A surviving copy and coverage by the selected source are separate results.",
    ),
  );
}

/** Render the walkthrough without controls or side effects. */
export function trustMergedSourceWalkthroughView(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): PickerView {
  const result = trustMergedSourceWalkthrough(proposal, listings);
  const { confirmedAlternatives, soleSourceLosses, unattributed } =
    result.outcomeCounts;
  return {
    title: "Merged source trust walkthrough",
    announcement: `Hypothetical review of removing ${cleanText(result.selectedSource)}: ${confirmedAlternatives} confirmed ${plural(confirmedAlternatives, "alternative", "alternatives")}, ${soleSourceLosses} sole-source ${plural(soleSourceLosses, "loss", "losses")}, ${unattributed} unattributed (unknown). No trust has been saved.`,
    body: [
      el("h2", {}, "Merged source trust walkthrough"),
      el("p", {}, result.readOnlyNote),
      el(
        "p",
        { class: "error" },
        el("strong", {}, cleanText(result.warning.text ?? "")),
      ),
      el(
        "p",
        {},
        "Current source set for each listing is shown beside the hypothetical result after removing the selected source.",
      ),
      el("p", {}, result.pausedNote),
      el(
        "section",
        { "aria-label": "Removal outcome breakdown" },
        el("h3", {}, "Removal outcome breakdown"),
        el(
          "ul",
          {},
          el(
            "li",
            {},
            `Confirmed alternative sources: ${confirmedAlternatives}`,
          ),
          el("li", {}, `Sole-source losses: ${soleSourceLosses}`),
          el("li", {}, `Unattributed (unknown outcome): ${unattributed}`),
        ),
        el(
          "p",
          {},
          `Compatibility totals: ${result.counts.survivingCopies} surviving ${plural(result.counts.survivingCopies, "copy", "copies")} (includes unattributed rows), ${result.counts.withoutSurvivingCopy} without surviving copy.`,
        ),
      ),
      el("ul", {}, ...result.items.map(renderItem)),
    ],
  };
}
