/** Read-only trust scope coverage preview for the current shortlist. */

import type {
  ApprovalDecision,
  ApprovalEvidence,
  ScanEvidence,
} from "../../core/src/approval-decisions.ts";
import {
  decideByTrust,
  trustWarning,
  type TrustLevel,
  type TrustWarning,
} from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";

export type TrustCoveragePublisher =
  | {
      readonly status: "official";
      readonly providerId: string;
      readonly name?: string;
    }
  | { readonly status: "unofficial" | "unknown" };

export type TrustCoverageListing = {
  readonly listingId: string;
  readonly skillId: string;
  readonly skillName: string;
  readonly repo: string;
  readonly path: string;
  readonly version: string;
  readonly publisher: TrustCoveragePublisher;
  readonly commitOnDefaultBranch: boolean;
  readonly sources: readonly string[];
  readonly scan: ScanEvidence;
};

export type TrustCoverageSourceAttribution =
  | "single-selected"
  | "multiple-with-selected"
  | "multiple-without-selected"
  | "missing-selected"
  | "single"
  | "multiple"
  | "none";

export type TrustCoverageProviderIdentity =
  | "verified-official"
  | "official-not-default-branch"
  | "unofficial"
  | "unknown";

export type TrustCoverageEntry = {
  readonly listing: TrustCoverageListing;
  readonly withinScope: boolean;
  readonly paused: boolean;
  readonly decision: ApprovalDecision | null;
  readonly matchedSources: readonly string[];
  readonly otherSources: readonly string[];
  readonly sourceAttribution: TrustCoverageSourceAttribution;
  readonly providerIdentity: TrustCoverageProviderIdentity;
  readonly explanation: string;
};

export type TrustCoverageCounts = {
  readonly total: number;
  readonly covered: number;
  readonly coveredPaused: number;
  readonly outsideScope: number;
  readonly outsideScopePaused: number;
  readonly multipleSources: number;
  readonly lackingSelectedSource: number;
  readonly unknownProvider: number;
};

export type TrustCoveragePreview = {
  readonly proposal: ProposedTrustSelection;
  readonly warning: TrustWarning;
  readonly readOnlyNote: string;
  readonly pausedNote: string;
  readonly items: readonly TrustCoverageEntry[];
  readonly counts: TrustCoverageCounts;
};

const READ_ONLY_NOTE =
  "Read-only preview. No trust has been saved, no loads have been approved, and no providers have been contacted.";

const PAUSED_NOTE =
  "Trust coverage alone cannot clear a paused item. A failed security scan still pauses any item.";

const VALID_SCOPES = new Set<string>(["skill", "provider", "source"]);
const VALID_SCANS = new Set<string>([
  "passed",
  "failed",
  "disabled",
  "missing",
  "ambiguous",
  "invalid",
]);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Trust coverage ${field} must be a non-empty string`);
  }
}

function assertProposal(proposal: ProposedTrustSelection): void {
  if (
    proposal === null ||
    typeof proposal !== "object" ||
    Array.isArray(proposal)
  ) {
    throw new TypeError("Trust coverage proposal must be an object");
  }
  assertText(proposal.reviewId, "reviewId");
  if (typeof proposal.scope !== "string" || !VALID_SCOPES.has(proposal.scope)) {
    throw new TypeError(
      "Trust coverage scope must be skill, provider, or source",
    );
  }
  assertText(proposal.subjectId, "subjectId");
  assertText(proposal.subjectName, "subjectName");
}

function assertListing(listing: TrustCoverageListing): void {
  if (
    listing === null ||
    typeof listing !== "object" ||
    Array.isArray(listing)
  ) {
    throw new TypeError("Trust coverage listing must be an object");
  }
  assertText(listing.listingId, "listingId");
  assertText(listing.skillId, "skillId");
  assertText(listing.skillName, "skillName");
  assertText(listing.repo, "repo");
  assertText(listing.path, "path");
  assertText(listing.version, "version");
  if (typeof listing.commitOnDefaultBranch !== "boolean") {
    throw new TypeError(
      "Trust coverage commitOnDefaultBranch must be a boolean",
    );
  }
  if (typeof listing.scan !== "string" || !VALID_SCANS.has(listing.scan)) {
    throw new TypeError("Trust coverage scan evidence is invalid");
  }
  const publisher = listing.publisher;
  if (
    publisher === null ||
    typeof publisher !== "object" ||
    Array.isArray(publisher) ||
    (publisher.status !== "official" &&
      publisher.status !== "unofficial" &&
      publisher.status !== "unknown")
  ) {
    throw new TypeError("Trust coverage publisher attribution is invalid");
  }
  if (publisher.status === "official") {
    assertText(publisher.providerId, "providerId");
    if (publisher.name !== undefined) {
      assertText(publisher.name, "provider name");
    }
  }
  if (
    !Array.isArray(listing.sources) ||
    listing.sources.some(
      (source) => typeof source !== "string" || source.trim() === "",
    ) ||
    new Set(listing.sources).size !== listing.sources.length
  ) {
    throw new TypeError(
      "Trust coverage sources must be distinct non-empty strings",
    );
  }
}

function previewGrant(
  proposal: ProposedTrustSelection,
  listing: TrustCoverageListing,
): ApprovalEvidence {
  if (proposal.scope === "skill") {
    return {
      valid: true,
      scope: "skill",
      scopeId: proposal.subjectId,
      setting: "one-time",
      operations: ["download", "load"],
      itemId: listing.skillId,
      approvedVersion: listing.version,
    };
  }
  return {
    valid: true,
    scope: proposal.scope,
    scopeId: proposal.subjectId,
    setting: "never-ask",
    operations: ["download", "load"],
  };
}

function providerIdentityOf(
  listing: TrustCoverageListing,
): TrustCoverageProviderIdentity {
  if (listing.publisher.status === "unknown") return "unknown";
  if (listing.publisher.status === "unofficial") return "unofficial";
  return listing.commitOnDefaultBranch
    ? "verified-official"
    : "official-not-default-branch";
}

function evaluateListing(
  proposal: ProposedTrustSelection,
  listing: TrustCoverageListing,
): TrustCoverageEntry {
  const grant = previewGrant(proposal, listing);
  const candidateSources: readonly (string | null)[] =
    listing.sources.length > 0 ? listing.sources : [null];
  const publisher =
    listing.publisher.status === "official"
      ? {
          status: "official" as const,
          providerId: listing.publisher.providerId,
        }
      : { status: listing.publisher.status };

  const matchedSources: string[] = [];
  const otherSources: string[] = [];
  let structuralMatch = false;
  let actualDecision: ApprovalDecision | null = null;

  const isNewItem = proposal.scope !== "skill";

  for (const source of candidateSources) {
    const scopeCheck = decideByTrust(
      {
        itemId: listing.skillId,
        version: listing.version,
        operation: "load",
        isNewItem,
        scan: "passed",
        source,
        publisher,
        commitOnDefaultBranch: listing.commitOnDefaultBranch,
      },
      [grant],
    );
    const matched = scopeCheck !== null && scopeCheck.outcome === "allowed";
    if (matched) {
      structuralMatch = true;
      if (source !== null) matchedSources.push(source);
    } else if (source !== null) {
      otherSources.push(source);
    }

    const decision = decideByTrust(
      {
        itemId: listing.skillId,
        version: listing.version,
        operation: "load",
        isNewItem,
        scan: listing.scan,
        source,
        publisher,
        commitOnDefaultBranch: listing.commitOnDefaultBranch,
      },
      [grant],
    );
    if (
      actualDecision === null ||
      (matched && actualDecision.outcome !== "paused")
    ) {
      actualDecision = decision;
    }
  }

  const paused =
    listing.scan === "failed" || actualDecision?.outcome === "paused";
  const hasMultipleSources = listing.sources.length > 1;
  const providerIdentity = providerIdentityOf(listing);

  let sourceAttribution: TrustCoverageSourceAttribution;
  if (proposal.scope === "source") {
    if (matchedSources.length > 0) {
      sourceAttribution = hasMultipleSources
        ? "multiple-with-selected"
        : "single-selected";
    } else {
      sourceAttribution = hasMultipleSources
        ? "multiple-without-selected"
        : "missing-selected";
    }
  } else if (listing.sources.length === 0) {
    sourceAttribution = "none";
  } else {
    sourceAttribution = hasMultipleSources ? "multiple" : "single";
  }

  const parts: string[] = [];
  if (structuralMatch) {
    if (proposal.scope === "skill") {
      parts.push("Matches the exact selected skill.");
    } else if (proposal.scope === "provider") {
      parts.push(
        `Matches verified provider ${cleanText(proposal.subjectName)} on the default branch.`,
      );
    } else {
      parts.push(
        `Attributed to selected source ${cleanText(proposal.subjectName)}.`,
      );
    }
  } else {
    if (proposal.scope === "skill") {
      parts.push("Different skill identity from the selected skill.");
    } else if (proposal.scope === "provider") {
      if (providerIdentity === "unknown") {
        parts.push(
          "Provider identity is unknown and kept separate from verified providers.",
        );
      } else if (providerIdentity === "unofficial") {
        parts.push(
          "Publisher is unofficial and not covered by provider trust.",
        );
      } else if (providerIdentity === "official-not-default-branch") {
        parts.push("Commit is not on the default branch.");
      } else {
        parts.push("Published by a different verified provider.");
      }
    } else {
      parts.push(
        `Lacks the selected source ${cleanText(proposal.subjectName)}.`,
      );
    }
  }

  if (proposal.scope !== "provider" && providerIdentity === "unknown") {
    parts.push("Provider identity is unknown.");
  }

  if (sourceAttribution === "multiple-with-selected") {
    parts.push(
      `Multiple source attributions (${listing.sources.map(cleanText).join(", ")}); includes selected source.`,
    );
  } else if (sourceAttribution === "multiple-without-selected") {
    parts.push(
      `Multiple source attributions (${listing.sources.map(cleanText).join(", ")}); lacks selected source.`,
    );
  } else if (sourceAttribution === "missing-selected") {
    parts.push(
      listing.sources.length === 0
        ? "No listing source attribution."
        : `Listed only on ${listing.sources.map(cleanText).join(", ")}.`,
    );
  } else if (sourceAttribution === "multiple") {
    parts.push(
      `Multiple source attributions (${listing.sources.map(cleanText).join(", ")}).`,
    );
  }

  if (paused) {
    parts.push(
      "Paused by a failed security scan; coverage alone cannot clear a paused item.",
    );
  } else if (
    actualDecision !== null &&
    actualDecision.outcome === "approval-required"
  ) {
    parts.push("Still requires explicit approval for the current scan status.");
  } else if (
    actualDecision !== null &&
    actualDecision.outcome === "unverified"
  ) {
    parts.push("Scan evidence is unverified.");
  }

  const frozenListing: TrustCoverageListing = Object.freeze({
    ...listing,
    publisher: Object.freeze({ ...listing.publisher }),
    sources: Object.freeze([...listing.sources]),
  });

  return Object.freeze({
    listing: frozenListing,
    withinScope: structuralMatch,
    paused,
    decision: actualDecision,
    matchedSources: Object.freeze(matchedSources),
    otherSources: Object.freeze(otherSources),
    sourceAttribution,
    providerIdentity,
    explanation: parts.join(" "),
  });
}

/** Build a read-only coverage summary for the current shortlist without changing trust state. */
export function previewTrustCoverage(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): TrustCoveragePreview {
  assertProposal(proposal);
  if (!Array.isArray(listings)) {
    throw new TypeError("Trust coverage listings must be an array");
  }
  const seenIds = new Set<string>();
  for (const listing of listings) {
    assertListing(listing);
    if (seenIds.has(listing.listingId)) {
      throw new TypeError(
        `Duplicate listingId in trust coverage preview: ${listing.listingId}`,
      );
    }
    seenIds.add(listing.listingId);
  }

  const frozenProposal: ProposedTrustSelection = Object.freeze({
    reviewId: proposal.reviewId,
    scope: proposal.scope,
    subjectId: proposal.subjectId,
    subjectName: proposal.subjectName,
  });
  const warning = Object.freeze(
    trustWarning(frozenProposal.scope, cleanText(frozenProposal.subjectName)),
  );
  const items = Object.freeze(
    listings.map((listing) => evaluateListing(frozenProposal, listing)),
  );

  const counts: TrustCoverageCounts = Object.freeze({
    total: items.length,
    covered: items.filter((entry) => entry.withinScope && !entry.paused).length,
    coveredPaused: items.filter((entry) => entry.withinScope && entry.paused)
      .length,
    outsideScope: items.filter((entry) => !entry.withinScope && !entry.paused)
      .length,
    outsideScopePaused: items.filter(
      (entry) => !entry.withinScope && entry.paused,
    ).length,
    multipleSources: items.filter((entry) => entry.listing.sources.length > 1)
      .length,
    lackingSelectedSource:
      frozenProposal.scope === "source"
        ? items.filter((entry) => entry.matchedSources.length === 0).length
        : 0,
    unknownProvider: items.filter(
      (entry) => entry.providerIdentity === "unknown",
    ).length,
  });

  return Object.freeze({
    proposal: frozenProposal,
    warning,
    readOnlyNote: READ_ONLY_NOTE,
    pausedNote: PAUSED_NOTE,
    items,
    counts,
  });
}

function warningNode(level: TrustLevel, name: string): ViewNode {
  const warning = trustWarning(level, cleanText(name));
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

function renderEntry(entry: TrustCoverageEntry): ViewNode {
  const listing = entry.listing;
  const sourcesText =
    listing.sources.length === 0
      ? "no source attribution"
      : listing.sources.map(cleanText).join(", ");
  const badges: string[] = [];
  if (entry.withinScope) badges.push("Within scope");
  else badges.push("Outside scope");
  if (entry.paused) badges.push("Paused");
  if (entry.sourceAttribution === "multiple-with-selected") {
    badges.push("Multiple sources (includes selected)");
  } else if (entry.sourceAttribution === "multiple-without-selected") {
    badges.push("Multiple sources (lacks selected)");
  } else if (entry.sourceAttribution === "missing-selected") {
    badges.push("Lacks selected source");
  } else if (listing.sources.length > 1) {
    badges.push("Multiple sources");
  }
  if (entry.providerIdentity === "unknown") {
    badges.push("Unknown provider");
  }

  return el(
    "li",
    {},
    el("strong", {}, cleanText(listing.skillName)),
    ` [${badges.join(" · ")}] — `,
    cleanText(listing.repo),
    " / ",
    cleanText(listing.path),
    " (",
    cleanText(listing.skillId),
    ") · ",
    providerLabel(listing),
    " · sources: ",
    sourcesText,
    ". ",
    entry.explanation,
  );
}

function renderSection(
  heading: string,
  emptyText: string,
  entries: readonly TrustCoverageEntry[],
): ViewNode {
  return el(
    "section",
    { "aria-label": heading },
    el("h3", {}, heading),
    entries.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...entries.map(renderEntry)),
  );
}

/** Render a read-only, accessible preview of which shortlist listings fall within the proposed scope. */
export function trustCoveragePreviewView(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): PickerView {
  const preview = previewTrustCoverage(proposal, listings);
  const { counts } = preview;

  const covered = preview.items.filter(
    (entry) =>
      entry.withinScope &&
      !entry.paused &&
      entry.providerIdentity !== "unknown",
  );
  const coveredPaused = preview.items.filter(
    (entry) =>
      entry.withinScope && entry.paused && entry.providerIdentity !== "unknown",
  );
  const unknownProvider = preview.items.filter(
    (entry) => entry.providerIdentity === "unknown",
  );
  const outside = preview.items.filter(
    (entry) => !entry.withinScope && entry.providerIdentity !== "unknown",
  );

  const body: ViewNode[] = [
    el("h2", {}, "Trust scope coverage preview"),
    el("p", {}, preview.readOnlyNote),
    el(
      "p",
      {},
      "Proposed scope: ",
      el("strong", {}, preview.proposal.scope),
      " — ",
      cleanText(preview.proposal.subjectName),
      " (",
      cleanText(preview.proposal.subjectId),
      ")",
    ),
    warningNode(preview.proposal.scope, preview.proposal.subjectName),
    el("p", {}, el("strong", {}, preview.pausedNote)),
    el(
      "section",
      { "aria-label": "Coverage summary" },
      el("h3", {}, "Coverage summary"),
      el(
        "ul",
        {},
        el("li", {}, `Visible listings: ${counts.total}`),
        el("li", {}, `Covered (not paused): ${counts.covered}`),
        el("li", {}, `Within scope, but paused: ${counts.coveredPaused}`),
        el(
          "li",
          {},
          `Outside scope: ${counts.outsideScope + counts.outsideScopePaused}`,
        ),
        el("li", {}, `Multiple source attributions: ${counts.multipleSources}`),
        ...(preview.proposal.scope === "source"
          ? [
              el(
                "li",
                {},
                `Lacking selected source: ${counts.lackingSelectedSource}`,
              ),
            ]
          : []),
        el("li", {}, `Unknown provider identity: ${counts.unknownProvider}`),
      ),
    ),
    renderSection(
      "Within proposed scope",
      "No known-provider listings fall within this scope.",
      covered,
    ),
    renderSection(
      "Within scope, but paused",
      "No within-scope listings are paused by a failed security scan.",
      coveredPaused,
    ),
    renderSection(
      "Unknown provider identity",
      "No listings have an unknown provider identity.",
      unknownProvider,
    ),
    renderSection(
      "Outside proposed scope",
      "No known-provider listings fall outside this scope.",
      outside,
    ),
  ];

  return {
    title: "Trust scope coverage preview",
    body,
    announcement: `Read-only coverage preview: ${counts.covered} covered, ${counts.coveredPaused} within scope but paused, ${counts.unknownProvider} unknown provider. No trust has been saved.`,
  };
}
