/** Connect the hypothetical merged-source walkthrough to an individual source trust warning. */

import {
  el,
  actionForm,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type {
  TrustCoverageListing,
  TrustCoverageProviderIdentity,
} from "./trust-coverage-preview.ts";
import {
  trustMergedSourceWalkthrough,
  type TrustMergedSourceSurvivalStatus,
  type TrustMergedSourceWalkthrough,
  type TrustMergedSourceWalkthroughItem,
} from "./trust-merged-source-walkthrough.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export const SOURCE_WARNING_SURVIVAL_OPEN_ACTION =
  "open-source-warning-survival";
export const SOURCE_WARNING_SURVIVAL_SELECT_ACTION =
  "select-source-warning-listing";
export const SOURCE_WARNING_SURVIVAL_BACK_ACTION = "back-to-source-warning";

export type SourceWarningSurvivalStage = "warning" | "overview" | "listing";

export type SourceWarningSurvivalDetail = {
  readonly listingId: string;
  readonly skillId: string;
  readonly skillName: string;
  readonly repo: string;
  readonly path: string;
  readonly version: string;
  readonly currentSources: readonly string[];
  readonly remainingAttributions: readonly string[];
  readonly survivalStatus: TrustMergedSourceSurvivalStatus;
  readonly survivingCopy: boolean;
  readonly survivalExplanation: string;
  readonly currentlyCoveredBySelectedSource: boolean;
  readonly coveredBySelectedSourceAfterRemoval: boolean;
  readonly coverageExplanation: string;
  readonly paused: boolean;
  readonly pauseExplanation: string;
  readonly providerIdentity: TrustCoverageProviderIdentity;
  readonly originSignature: string;
};

export type SourceWarningSurvivalInspectionState = {
  readonly proposal: ProposedTrustSelection & { readonly scope: "source" };
  readonly listings: readonly TrustCoverageListing[];
  readonly stage: SourceWarningSurvivalStage;
  readonly selectedListingId: string | null;
  readonly selectedOriginSignature: string | null;
  readonly walkthrough: TrustMergedSourceWalkthrough;
  readonly selectedDetail: SourceWarningSurvivalDetail | null;
  readonly evidenceChanged: boolean;
  readonly notice: string | null;
};

export type SourceWarningSurvivalInspectionResult = {
  readonly status: "warning" | "overview" | "listing" | "refreshed" | "invalid";
  readonly state: SourceWarningSurvivalInspectionState;
  readonly view: PickerView;
  readonly message: string | null;
};

const OTHER_SITES_NOTE =
  "Remaining attributions on other sites are not treated as approved or trusted.";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function freezeListing(listing: TrustCoverageListing): TrustCoverageListing {
  return Object.freeze({
    ...listing,
    publisher: Object.freeze({ ...listing.publisher }),
    sources: Object.freeze([...listing.sources]),
  });
}

function freezeListings(
  listings: readonly TrustCoverageListing[],
): readonly TrustCoverageListing[] {
  return Object.freeze(listings.map(freezeListing));
}

function originIdentitySignature(listing: TrustCoverageListing): string {
  const publisher =
    listing.publisher.status === "official"
      ? {
          status: listing.publisher.status,
          providerId: listing.publisher.providerId,
          name: listing.publisher.name ?? null,
        }
      : { status: listing.publisher.status };
  return JSON.stringify({
    skillId: listing.skillId,
    repo: listing.repo,
    path: listing.path,
    version: listing.version,
    publisher,
    commitOnDefaultBranch: listing.commitOnDefaultBranch,
  });
}

function listingEvidenceSignature(listing: TrustCoverageListing): string {
  return JSON.stringify({
    listingId: listing.listingId,
    skillName: listing.skillName,
    origin: originIdentitySignature(listing),
    sources: listing.sources,
    scan: listing.scan,
  });
}

function sameListings(
  left: readonly TrustCoverageListing[],
  right: readonly TrustCoverageListing[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      listingEvidenceSignature(item) ===
      listingEvidenceSignature(right[index]!),
  );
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

function buildSurvivalExplanation(
  selectedSource: string,
  item: TrustMergedSourceWalkthroughItem,
): string {
  const sourceLabel = cleanText(selectedSource);
  switch (item.survivalStatus) {
    case "confirmed-alternative": {
      const remaining = item.sourcesAfterRemoval.map(cleanText).join(", ");
      return `Survives: other attributed ${item.sourcesAfterRemoval.length === 1 ? "source remains" : "sources remain"} if ${sourceLabel} disappeared (${remaining}). ${OTHER_SITES_NOTE}`;
    }
    case "sole-source-loss":
      return `Does not survive: ${sourceLabel} is the only attributed source, so no attributed source would remain if it disappeared.`;
    case "unattributed":
      return `Survival is unknown: no source attribution was supplied, so disappearance of ${sourceLabel} cannot be treated as a verified alternative or a confirmed loss.`;
  }
}

function buildCoverageExplanation(
  selectedSource: string,
  item: TrustMergedSourceWalkthroughItem,
): string {
  const sourceLabel = cleanText(selectedSource);
  const currentPart = item.currentlyCoveredBySelectedSource
    ? `Currently covered by ${sourceLabel}`
    : `Not currently covered by ${sourceLabel}`;
  const afterPart = item.coveredBySelectedSourceAfterRemoval
    ? `would still be covered by ${sourceLabel} after hypothetical removal`
    : `would not be covered by ${sourceLabel} after hypothetical removal`;
  return `${currentPart}, and ${afterPart}. Whether a listing survives and whether the selected source still covers it are separate results.`;
}

function buildPauseExplanation(item: TrustMergedSourceWalkthroughItem): string {
  return item.paused
    ? "Paused by a failed security scan. Trust coverage or remaining attributions alone cannot clear this pause state."
    : "Not paused by a failed security scan in the supplied evidence.";
}

function buildDetail(
  selectedSource: string,
  item: TrustMergedSourceWalkthroughItem,
): SourceWarningSurvivalDetail {
  return Object.freeze({
    listingId: item.listing.listingId,
    skillId: item.listing.skillId,
    skillName: item.listing.skillName,
    repo: item.listing.repo,
    path: item.listing.path,
    version: item.listing.version,
    currentSources: Object.freeze([...item.currentSources]),
    remainingAttributions: Object.freeze([...item.sourcesAfterRemoval]),
    survivalStatus: item.survivalStatus,
    survivingCopy: item.survivingCopy,
    survivalExplanation: buildSurvivalExplanation(selectedSource, item),
    currentlyCoveredBySelectedSource: item.currentlyCoveredBySelectedSource,
    coveredBySelectedSourceAfterRemoval:
      item.coveredBySelectedSourceAfterRemoval,
    coverageExplanation: buildCoverageExplanation(selectedSource, item),
    paused: item.paused,
    pauseExplanation: buildPauseExplanation(item),
    providerIdentity: item.providerIdentity,
    originSignature: originIdentitySignature(item.listing),
  });
}

function providerLabel(identity: TrustCoverageProviderIdentity): string {
  switch (identity) {
    case "verified-official":
      return "Verified provider";
    case "official-not-default-branch":
      return "Official provider, not default branch";
    case "unofficial":
      return "Unofficial publisher";
    case "unknown":
      return "Unknown provider";
  }
}

function sourceList(sources: readonly string[]): string {
  return sources.length === 0 ? "none" : sources.map(cleanText).join(", ");
}

function hiddenBase(
  proposal: ProposedTrustSelection & { readonly scope: "source" },
): Readonly<Record<string, string>> {
  return {
    reviewId: proposal.reviewId,
    source: proposal.subjectId,
  };
}

function makeState(
  proposal: ProposedTrustSelection & { readonly scope: "source" },
  listings: readonly TrustCoverageListing[],
  stage: SourceWarningSurvivalStage,
  selectedListingId: string | null,
  evidenceChanged: boolean,
  notice: string | null,
): SourceWarningSurvivalInspectionState {
  const walkthrough = trustMergedSourceWalkthrough(proposal, listings);
  const frozenListings = freezeListings(
    walkthrough.items.map((i) => i.listing),
  );
  const selectedItem =
    stage === "listing" && selectedListingId !== null
      ? walkthrough.items.find(
          (item) => item.listing.listingId === selectedListingId,
        )
      : undefined;
  const effectiveStage: SourceWarningSurvivalStage =
    stage === "listing" && selectedItem === undefined ? "overview" : stage;
  const selectedDetail =
    selectedItem !== undefined
      ? buildDetail(walkthrough.selectedSource, selectedItem)
      : null;

  return Object.freeze({
    proposal,
    listings: frozenListings,
    stage: effectiveStage,
    selectedListingId:
      selectedDetail !== null ? selectedDetail.listingId : null,
    selectedOriginSignature:
      selectedDetail !== null ? selectedDetail.originSignature : null,
    walkthrough,
    selectedDetail,
    evidenceChanged,
    notice,
  });
}

/** Create the individual source trust warning state connected to hypothetical survival inspection. */
export function createSourceWarningSurvivalInspection(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
  stage: SourceWarningSurvivalStage = "warning",
): SourceWarningSurvivalInspectionState {
  const walkthrough = trustMergedSourceWalkthrough(proposal, listings);
  const frozenProposal: ProposedTrustSelection & { readonly scope: "source" } =
    Object.freeze({
      reviewId: proposal.reviewId,
      scope: "source" as const,
      subjectId: proposal.subjectId,
      subjectName: proposal.subjectName,
    });
  const frozenListings = freezeListings(
    walkthrough.items.map((i) => i.listing),
  );
  return Object.freeze({
    proposal: frozenProposal,
    listings: frozenListings,
    stage: stage === "listing" ? "overview" : stage,
    selectedListingId: null,
    selectedOriginSignature: null,
    walkthrough,
    selectedDetail: null,
    evidenceChanged: false,
    notice: null,
  });
}

/** Recompute inspection state whenever supplied listing evidence changes. */
export function refreshSourceWarningSurvivalInspection(
  state: SourceWarningSurvivalInspectionState,
  suppliedListings: readonly TrustCoverageListing[],
): SourceWarningSurvivalInspectionResult {
  const nextWalkthrough = trustMergedSourceWalkthrough(
    state.proposal,
    suppliedListings,
  );
  const nextListings = freezeListings(
    nextWalkthrough.items.map((item) => item.listing),
  );
  if (sameListings(state.listings, nextListings)) {
    return {
      status: state.stage,
      state,
      view: renderSourceWarningSurvivalInspection(state),
      message: null,
    };
  }

  let nextStage: SourceWarningSurvivalStage = state.stage;
  let nextSelectedId: string | null = state.selectedListingId;
  let message =
    "Listing evidence changed during inspection. Survival and coverage results were recomputed.";

  if (state.stage === "listing" && state.selectedListingId !== null) {
    const previousDetail = state.selectedDetail;
    const nextItem = nextWalkthrough.items.find(
      (item) => item.listing.listingId === state.selectedListingId,
    );
    if (nextItem === undefined) {
      nextStage = "overview";
      nextSelectedId = null;
      message =
        "The selected listing is no longer in the supplied evidence. Returned to the recomputed walkthrough.";
    } else {
      const nextOrigin = originIdentitySignature(nextItem.listing);
      if (
        previousDetail !== null &&
        nextOrigin !== previousDetail.originSignature
      ) {
        message =
          previousDetail.skillName === nextItem.listing.skillName
            ? `Listing evidence changed during inspection: origin changed even though the visible name "${cleanText(nextItem.listing.skillName)}" stayed the same. Survival and coverage results were recomputed.`
            : "Listing evidence changed during inspection: origin changed. Survival and coverage results were recomputed.";
      }
    }
  }

  const nextState = makeState(
    state.proposal,
    nextListings,
    nextStage,
    nextSelectedId,
    true,
    message,
  );
  return {
    status: "refreshed",
    state: nextState,
    view: renderSourceWarningSurvivalInspection(nextState),
    message,
  };
}

function warningHeaderNodes(
  state: SourceWarningSurvivalInspectionState,
): ViewNode[] {
  const { walkthrough } = state;
  const nodes: ViewNode[] = [];
  if (state.notice !== null) {
    nodes.push(el("p", { role: "status" }, state.notice));
  }
  nodes.push(el("p", {}, walkthrough.readOnlyNote));
  nodes.push(el("p", {}, OTHER_SITES_NOTE));
  nodes.push(
    el(
      "p",
      { class: "error" },
      el("strong", {}, cleanText(walkthrough.warning.text ?? "")),
    ),
  );
  nodes.push(el("p", {}, walkthrough.pausedNote));
  return nodes;
}

function renderWalkthroughRow(
  proposal: ProposedTrustSelection & { readonly scope: "source" },
  item: TrustMergedSourceWalkthroughItem,
): ViewNode {
  const badges = [
    survivalStatusLabel(item.survivalStatus),
    item.currentlyCoveredBySelectedSource
      ? "Currently covered by selected source"
      : "Not currently covered by selected source",
    providerLabel(item.providerIdentity),
  ];
  if (item.paused) badges.push("Paused");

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
      " (",
      cleanText(item.listing.skillId),
      ")",
    ),
    el(
      "p",
      {},
      "Current sources: ",
      sourceList(item.currentSources),
      " · Remaining if removed: ",
      sourceList(item.sourcesAfterRemoval),
    ),
    actionForm(
      SOURCE_WARNING_SURVIVAL_SELECT_ACTION,
      {
        ...hiddenBase(proposal),
        listingId: item.listing.listingId,
      },
      el(
        "button",
        { type: "submit" },
        `Inspect survival for ${cleanText(item.listing.skillName)} (${cleanText(item.listing.repo)} / ${cleanText(item.listing.path)})`,
      ),
    ),
  );
}

/** Render the current warning, walkthrough overview, or selected listing survival detail. */
export function renderSourceWarningSurvivalInspection(
  state: SourceWarningSurvivalInspectionState,
): PickerView {
  const sourceLabel = cleanText(state.walkthrough.selectedSource);
  const { counts, outcomeCounts } = state.walkthrough;

  if (state.stage === "warning") {
    return {
      title: "Source trust warning",
      announcement:
        state.notice ??
        `${cleanText(state.walkthrough.warning.text ?? "")} Inspect hypothetical removal of ${sourceLabel} for ${counts.total} ${counts.total === 1 ? "listing" : "listings"} (${counts.paused} paused). No trust has been saved.`,
      body: [
        el("h2", {}, `Source trust warning: ${sourceLabel}`),
        ...warningHeaderNodes(state),
        el(
          "section",
          { "aria-label": "Hypothetical removal summary" },
          el("h3", {}, "Hypothetical removal summary"),
          el(
            "ul",
            {},
            el("li", {}, `Listings inspected: ${counts.total}`),
            el(
              "li",
              {},
              `Confirmed alternative sources: ${outcomeCounts.confirmedAlternatives}`,
            ),
            el(
              "li",
              {},
              `Sole-source losses: ${outcomeCounts.soleSourceLosses}`,
            ),
            el(
              "li",
              {},
              `Unattributed (unknown outcome): ${outcomeCounts.unattributed}`,
            ),
            el("li", {}, `Paused items: ${counts.paused}`),
          ),
        ),
        actionForm(
          SOURCE_WARNING_SURVIVAL_OPEN_ACTION,
          hiddenBase(state.proposal),
          el(
            "button",
            { type: "submit" },
            `Walk through listings if ${sourceLabel} disappeared`,
          ),
        ),
      ],
    };
  }

  if (state.stage === "overview" || state.selectedDetail === null) {
    return {
      title: "Merged source trust walkthrough",
      announcement:
        state.notice ??
        `Hypothetical walkthrough for ${sourceLabel}: ${outcomeCounts.confirmedAlternatives} confirmed ${outcomeCounts.confirmedAlternatives === 1 ? "alternative" : "alternatives"}, ${outcomeCounts.soleSourceLosses} sole-source ${outcomeCounts.soleSourceLosses === 1 ? "loss" : "losses"}, ${outcomeCounts.unattributed} unattributed. Select a listing to inspect remaining attributions.`,
      body: [
        el("h2", {}, `Merged source trust walkthrough: ${sourceLabel}`),
        ...warningHeaderNodes(state),
        el(
          "section",
          { "aria-label": "Walkthrough listings" },
          el("h3", {}, "Select a listing to inspect"),
          state.walkthrough.items.length === 0
            ? el("p", {}, "No listings were supplied for this walkthrough.")
            : el(
                "ul",
                {},
                ...state.walkthrough.items.map((item) =>
                  renderWalkthroughRow(state.proposal, item),
                ),
              ),
        ),
        actionForm(
          SOURCE_WARNING_SURVIVAL_BACK_ACTION,
          hiddenBase(state.proposal),
          el(
            "button",
            { type: "submit" },
            `Return to source trust warning for ${sourceLabel}`,
          ),
        ),
      ],
    };
  }

  const detail = state.selectedDetail;
  return {
    title: "Listing survival inspection",
    announcement:
      state.notice ??
      `Inspecting ${cleanText(detail.skillName)} (${cleanText(detail.repo)} / ${cleanText(detail.path)}): ${survivalStatusLabel(detail.survivalStatus)}. ${detail.paused ? "Paused." : "Not paused."}`,
    body: [
      el("h2", {}, `Listing survival: ${cleanText(detail.skillName)}`),
      ...warningHeaderNodes(state),
      el(
        "section",
        { "aria-label": "Listing identity" },
        el("h3", {}, "Listing identity"),
        el(
          "p",
          {},
          cleanText(detail.repo),
          " / ",
          cleanText(detail.path),
          " (",
          cleanText(detail.skillId),
          ") · version ",
          cleanText(detail.version),
          " · ",
          providerLabel(detail.providerIdentity),
        ),
        el(
          "p",
          {},
          "Current source attributions: ",
          sourceList(detail.currentSources),
        ),
        el(
          "p",
          {},
          `Other attributions remaining if ${sourceLabel} disappeared: `,
          sourceList(detail.remainingAttributions),
        ),
      ),
      el(
        "section",
        { "aria-label": "Survival result" },
        el("h3", {}, "Does the listing survive?"),
        el(
          "p",
          {},
          el("strong", {}, survivalStatusLabel(detail.survivalStatus)),
        ),
        el("p", {}, detail.survivalExplanation),
      ),
      el(
        "section",
        { "aria-label": "Selected source coverage" },
        el("h3", {}, `Does ${sourceLabel} still cover it?`),
        el("p", {}, detail.coverageExplanation),
      ),
      el(
        "section",
        { "aria-label": "Pause state" },
        el("h3", {}, "Pause state"),
        el("p", {}, detail.paused ? el("strong", {}, "Paused") : "Not paused"),
        el("p", {}, detail.pauseExplanation),
      ),
      actionForm(
        SOURCE_WARNING_SURVIVAL_OPEN_ACTION,
        hiddenBase(state.proposal),
        el("button", { type: "submit" }, "Back to walkthrough listings"),
      ),
      actionForm(
        SOURCE_WARNING_SURVIVAL_BACK_ACTION,
        hiddenBase(state.proposal),
        el(
          "button",
          { type: "submit" },
          `Return to source trust warning for ${sourceLabel}`,
        ),
      ),
    ],
  };
}

/** Handle warning, listing selection, and return actions, recomputing when evidence changes. */
export function submitSourceWarningSurvivalInspection(
  state: SourceWarningSurvivalInspectionState,
  values: ActionValues,
  suppliedListings: readonly TrustCoverageListing[] = state.listings,
): SourceWarningSurvivalInspectionResult {
  const refreshed = refreshSourceWarningSurvivalInspection(
    state,
    suppliedListings,
  );
  const current = refreshed.state;
  const evidenceWasRefreshed = refreshed.status === "refreshed";

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted inspection action is invalid.";
    return {
      status: "invalid",
      state: current,
      view: renderSourceWarningSurvivalInspection(current),
      message,
    };
  }

  const action = singleValue(values, "action");
  const reviewId = singleValue(values, "reviewId");
  const source = singleValue(values, "source");

  if (
    reviewId !== current.proposal.reviewId ||
    source !== current.proposal.subjectId
  ) {
    const message = "This source warning inspection is no longer current.";
    return {
      status: "invalid",
      state: current,
      view: renderSourceWarningSurvivalInspection(current),
      message,
    };
  }

  if (action === SOURCE_WARNING_SURVIVAL_BACK_ACTION) {
    const nextState = makeState(
      current.proposal,
      current.listings,
      "warning",
      null,
      evidenceWasRefreshed,
      evidenceWasRefreshed ? refreshed.message : null,
    );
    return {
      status: evidenceWasRefreshed ? "refreshed" : "warning",
      state: nextState,
      view: renderSourceWarningSurvivalInspection(nextState),
      message: evidenceWasRefreshed ? refreshed.message : null,
    };
  }

  if (action === SOURCE_WARNING_SURVIVAL_OPEN_ACTION) {
    const nextState = makeState(
      current.proposal,
      current.listings,
      "overview",
      null,
      evidenceWasRefreshed,
      evidenceWasRefreshed ? refreshed.message : null,
    );
    return {
      status: evidenceWasRefreshed ? "refreshed" : "overview",
      state: nextState,
      view: renderSourceWarningSurvivalInspection(nextState),
      message: evidenceWasRefreshed ? refreshed.message : null,
    };
  }

  if (action === SOURCE_WARNING_SURVIVAL_SELECT_ACTION) {
    const listingId = singleValue(values, "listingId");
    const target =
      listingId !== null
        ? current.walkthrough.items.find(
            (item) => item.listing.listingId === listingId,
          )
        : undefined;
    if (target === undefined) {
      const message =
        "The selected listing is not available in the current walkthrough.";
      return {
        status: evidenceWasRefreshed ? "refreshed" : "invalid",
        state: current,
        view: renderSourceWarningSurvivalInspection(current),
        message: evidenceWasRefreshed ? refreshed.message : message,
      };
    }
    const nextState = makeState(
      current.proposal,
      current.listings,
      "listing",
      target.listing.listingId,
      evidenceWasRefreshed,
      evidenceWasRefreshed ? refreshed.message : null,
    );
    return {
      status: evidenceWasRefreshed ? "refreshed" : "listing",
      state: nextState,
      view: renderSourceWarningSurvivalInspection(nextState),
      message: evidenceWasRefreshed ? refreshed.message : null,
    };
  }

  const message = "Choose a valid source warning inspection action.";
  return {
    status: evidenceWasRefreshed ? "refreshed" : "invalid",
    state: current,
    view: renderSourceWarningSurvivalInspection(current),
    message: evidenceWasRefreshed ? refreshed.message : message,
  };
}
