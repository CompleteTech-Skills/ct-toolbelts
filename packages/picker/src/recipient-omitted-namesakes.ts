/**
 * Offline read-only explanation when a surviving item in a recipient's chosen
 * remainder shares its visible display name with one or more omitted items.
 *
 * Uses RecipientRemainderProvenanceReview without mutating inputs, loading
 * items, setting up servers, or implying that a surviving namesake replaces
 * an excluded occurrence.
 */

import type {
  ExcludedItemRecord,
  RecipientRemainderProvenanceReview,
  RemainingItemProvenance,
  RemainderReviewStatus,
} from "../../core/src/recipient-remainder-provenance.ts";
import type { UnavailableReason } from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type NamesakeSkillOccurrence = {
  readonly kind: "skill";
  readonly itemIndex: number;
  readonly displayName: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly foundOn?: readonly string[];
};

export type NamesakeToolOccurrence = {
  readonly kind: "tool";
  readonly itemIndex: number;
  readonly toolIndex: number;
  readonly displayName: string;
  readonly server: string;
  readonly fingerprint: string;
};

export type NamesakeOccurrence =
  NamesakeSkillOccurrence | NamesakeToolOccurrence;

export type OmittedSkillNamesake = NamesakeSkillOccurrence & {
  readonly reason: UnavailableReason;
  readonly reasonLabel: string;
  readonly message: string;
};

export type OmittedToolNamesake = NamesakeToolOccurrence & {
  readonly reason: UnavailableReason;
  readonly reasonLabel: string;
  readonly message: string;
};

export type OmittedNamesakeOccurrence =
  OmittedSkillNamesake | OmittedToolNamesake;

export type RecipientOmittedNamesakeGroup = {
  readonly displayName: string;
  readonly surviving: readonly NamesakeOccurrence[];
  readonly omitted: readonly OmittedNamesakeOccurrence[];
  readonly note: string;
};

export type RecipientOmittedNamesakesReport = {
  readonly status: RemainderReviewStatus;
  readonly proposedOnly: true;
  readonly setupPerformed: false;
  readonly downloadPerformed: false;
  readonly groups: readonly RecipientOmittedNamesakeGroup[];
  readonly summary: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

const PROPOSAL_NOTE =
  "Proposal only: no items have been loaded, set up, or downloaded.";

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function reasonHeading(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository access unavailable";
    case "repo-not-checked":
      return "Repository access unknown (could not be checked)";
    case "server-without-address":
      return "Local server absent and has no address";
    case "server-presence-not-checked":
      return "Local server presence unknown (could not be checked)";
  }
}

function compareOccurrences(
  left: NamesakeOccurrence,
  right: NamesakeOccurrence,
): number {
  if (left.itemIndex !== right.itemIndex) {
    return left.itemIndex - right.itemIndex;
  }
  const leftTool = left.kind === "tool" ? left.toolIndex : -1;
  const rightTool = right.kind === "tool" ? right.toolIndex : -1;
  return leftTool - rightTool;
}

function extractSurvivingOccurrences(
  remaining: readonly RemainingItemProvenance[],
): NamesakeOccurrence[] {
  const occurrences: NamesakeOccurrence[] = [];
  for (const entry of remaining) {
    if (entry.kind === "skill") {
      const skillOccurrence: NamesakeSkillOccurrence = {
        kind: "skill",
        itemIndex: entry.itemIndex,
        displayName: cleanText(entry.name),
        repo: cleanText(entry.repo),
        path: cleanText(entry.path),
        commit: cleanText(entry.commit),
        ...(entry.foundOn !== undefined
          ? { foundOn: entry.foundOn.map(cleanText) }
          : {}),
      };
      occurrences.push(skillOccurrence);
      continue;
    }

    const server = cleanText(entry.server);
    for (let toolIndex = 0; toolIndex < entry.tools.length; toolIndex++) {
      const tool = entry.tools[toolIndex]!;
      occurrences.push({
        kind: "tool",
        itemIndex: entry.itemIndex,
        toolIndex,
        displayName: cleanText(tool.name),
        server,
        fingerprint: cleanText(tool.fingerprint),
      });
    }
  }
  return occurrences;
}

function extractOmittedOccurrences(
  excluded: readonly ExcludedItemRecord[],
): OmittedNamesakeOccurrence[] {
  const occurrences: OmittedNamesakeOccurrence[] = [];
  for (const entry of excluded) {
    const label = reasonHeading(entry.reason);
    const message = cleanText(entry.message);
    if (entry.kind === "skill") {
      const skillOccurrence: OmittedSkillNamesake = {
        kind: "skill",
        itemIndex: entry.itemIndex,
        displayName: cleanText(entry.label),
        repo: cleanText(entry.repo ?? ""),
        path: cleanText(entry.path ?? ""),
        commit: cleanText(entry.commit ?? ""),
        ...(entry.foundOn !== undefined
          ? { foundOn: entry.foundOn.map(cleanText) }
          : {}),
        reason: entry.reason,
        reasonLabel: label,
        message,
      };
      occurrences.push(skillOccurrence);
      continue;
    }

    const server = cleanText(entry.server ?? entry.label);
    for (let toolIndex = 0; toolIndex < entry.tools.length; toolIndex++) {
      const tool = entry.tools[toolIndex]!;
      occurrences.push({
        kind: "tool",
        itemIndex: entry.itemIndex,
        toolIndex,
        displayName: cleanText(tool.name),
        server,
        fingerprint: cleanText(tool.fingerprint),
        reason: entry.reason,
        reasonLabel: label,
        message,
      });
    }
  }
  return occurrences;
}

function buildGroupNote(displayName: string): string {
  return `Sharing the display name "${displayName}" does not mean any surviving item replaces or equals an omitted occurrence. Review each occurrence by its own origin and omission reason.`;
}

function buildSummary(
  status: RemainderReviewStatus,
  groups: readonly RecipientOmittedNamesakeGroup[],
): string {
  if (status === "cancelled") {
    return `Cancelled. No remainder or namesake comparison is proposed. ${PROPOSAL_NOTE}`;
  }
  if (status === "needs-choice") {
    return `A recipient choice is still required before comparing surviving and omitted names. ${PROPOSAL_NOTE}`;
  }
  if (status === "empty") {
    return `No surviving items remain to compare with omitted items. ${PROPOSAL_NOTE}`;
  }
  if (groups.length === 0) {
    return `No surviving item shares its display name with an omitted item. ${PROPOSAL_NOTE}`;
  }
  const label = groups.length === 1 ? "display name" : "display names";
  return `${groups.length} shared ${label} appear in both the proposed remainder and the omitted list. Sharing a name does not mean a surviving item replaces an omitted occurrence. ${PROPOSAL_NOTE}`;
}

/**
 * Pair surviving and omitted occurrences from a recipient remainder provenance
 * review by cleaned visible display name while retaining every original belt
 * position, kind, provenance detail, and omission reason.
 */
export function findRecipientOmittedNamesakes(
  review: RecipientRemainderProvenanceReview,
): RecipientOmittedNamesakesReport {
  if (review === null || typeof review !== "object") {
    throw new TypeError("review must be an object");
  }

  if (review.status !== "proposed") {
    return {
      status: review.status,
      proposedOnly: true,
      setupPerformed: false,
      downloadPerformed: false,
      groups: [],
      summary: buildSummary(review.status, []),
    };
  }

  const survivingByName = new Map<string, NamesakeOccurrence[]>();
  for (const occurrence of extractSurvivingOccurrences(review.remaining)) {
    const list = survivingByName.get(occurrence.displayName);
    if (list === undefined) {
      survivingByName.set(occurrence.displayName, [occurrence]);
    } else {
      list.push(occurrence);
    }
  }

  const omittedByName = new Map<string, OmittedNamesakeOccurrence[]>();
  for (const occurrence of extractOmittedOccurrences(review.excluded)) {
    if (!survivingByName.has(occurrence.displayName)) {
      continue;
    }
    const list = omittedByName.get(occurrence.displayName);
    if (list === undefined) {
      omittedByName.set(occurrence.displayName, [occurrence]);
    } else {
      list.push(occurrence);
    }
  }

  const groups: RecipientOmittedNamesakeGroup[] = [];
  for (const [displayName, omitted] of omittedByName) {
    const surviving = survivingByName.get(displayName);
    if (surviving === undefined || surviving.length === 0) {
      continue;
    }
    const sortedSurviving = [...surviving].sort(compareOccurrences);
    const sortedOmitted = [...omitted].sort(compareOccurrences);
    groups.push({
      displayName,
      surviving: sortedSurviving,
      omitted: sortedOmitted,
      note: buildGroupNote(displayName),
    });
  }

  groups.sort((left, right) => {
    const first = compareOccurrences(left.surviving[0]!, right.surviving[0]!);
    if (first !== 0) return first;
    return left.displayName < right.displayName
      ? -1
      : left.displayName > right.displayName
        ? 1
        : 0;
  });

  return {
    status: "proposed",
    proposedOnly: true,
    setupPerformed: false,
    downloadPerformed: false,
    groups,
    summary: buildSummary("proposed", groups),
  };
}

function renderOccurrenceDetails(
  occurrence: NamesakeOccurrence | OmittedNamesakeOccurrence,
): ViewNode[] {
  const details: ViewNode[] = [
    el("dt", {}, "Original position"),
    el("dd", {}, `Item ${occurrence.itemIndex + 1}`),
    el("dt", {}, "Kind"),
    el("dd", {}, occurrence.kind),
  ];

  if (occurrence.kind === "skill") {
    details.push(
      el("dt", {}, "Repository"),
      el("dd", {}, el("code", {}, occurrence.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, el("code", {}, occurrence.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, occurrence.commit)),
    );
  } else {
    details.push(
      el("dt", {}, "Server"),
      el("dd", {}, el("code", {}, occurrence.server)),
      el("dt", {}, "Fingerprint"),
      el("dd", {}, el("code", {}, occurrence.fingerprint)),
    );
  }

  if ("reason" in occurrence) {
    details.push(
      el("dt", {}, "Omission reason"),
      el("dd", {}, occurrence.reasonLabel),
      el("dt", {}, "Details"),
      el("dd", {}, occurrence.message),
    );
  }

  return details;
}

function renderOccurrence(
  occurrence: NamesakeOccurrence | OmittedNamesakeOccurrence,
): ViewNode {
  const heading =
    occurrence.kind === "skill"
      ? `Item ${occurrence.itemIndex + 1} — skill ${occurrence.displayName}`
      : `Item ${occurrence.itemIndex + 1} — tool ${occurrence.displayName}`;
  return el(
    "li",
    {},
    el("strong", {}, heading),
    el("dl", {}, ...renderOccurrenceDetails(occurrence)),
  );
}

function renderGroup(group: RecipientOmittedNamesakeGroup): ViewNode {
  return el(
    "section",
    {},
    el("h3", {}, group.displayName),
    el("p", {}, group.note),
    el("h4", {}, `In proposed remainder (${group.surviving.length})`),
    el("ul", {}, ...group.surviving.map(renderOccurrence)),
    el("h4", {}, `Omitted (${group.omitted.length})`),
    el("ul", {}, ...group.omitted.map(renderOccurrence)),
  );
}

/**
 * Render a read-only proposal section listing any surviving items that share a
 * visible display name with omitted items. Never loads items or renders forms.
 */
export function recipientOmittedNamesakesSection(
  review: RecipientRemainderProvenanceReview,
): ViewNode {
  const report = findRecipientOmittedNamesakes(review);
  return el(
    "section",
    {},
    el("h2", {}, "Shared names with omitted items"),
    el("p", {}, report.summary),
    ...report.groups.map(renderGroup),
  );
}

/**
 * Render a standalone read-only PickerView proposal comparing surviving and
 * omitted items that share a visible display name. Never loads anything.
 */
export function recipientOmittedNamesakesView(
  review: RecipientRemainderProvenanceReview,
): PickerView {
  const report = findRecipientOmittedNamesakes(review);
  const body: ViewNode[] = [
    el("p", {}, report.summary),
    ...report.groups.map(renderGroup),
  ];
  return {
    title: "Shared names with omitted items (proposal)",
    body,
    announcement: report.summary,
  };
}
