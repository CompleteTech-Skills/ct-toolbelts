/** Read-only grouping of ambiguous skill and tool names in a valid import preview. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const NO_SERVER_ADDRESS_LABEL = "Local server (no address provided)";

export type SkillHomonymOccurrence = {
  readonly kind: "skill";
  /** Zero-based position in preview.rows. */
  readonly rowIndex: number;
  /** One-based position in preview.rows. */
  readonly rowPosition: number;
  /** Stable row reference independent of display name. */
  readonly rowRef: string;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type ToolHomonymOccurrence = {
  readonly kind: "tool";
  /** Zero-based position in preview.rows. */
  readonly rowIndex: number;
  /** One-based position in preview.rows. */
  readonly rowPosition: number;
  /** Stable row reference independent of display name. */
  readonly rowRef: string;
  readonly name: string;
  readonly server: string;
  readonly address: string | null;
  readonly addressLabel: string;
  readonly hasAddress: boolean;
  readonly fingerprint: string;
};

export type HomonymOccurrence = SkillHomonymOccurrence | ToolHomonymOccurrence;

export type HomonymKindSummary =
  "skill-and-tool" | "skills-only" | "tools-only";

export type HomonymGroup = {
  readonly normalizedLabel: string;
  readonly displayLabels: readonly string[];
  readonly hasCaseVariants: boolean;
  readonly hasSkill: boolean;
  readonly hasTool: boolean;
  readonly kindSummary: HomonymKindSummary;
  readonly occurrences: readonly HomonymOccurrence[];
};

export type SkillToolHomonymsSummary = {
  readonly readOnly: true;
  /** Inspecting homonyms never grants approval or trust. */
  readonly approval: "none";
  readonly totalRows: number;
  readonly groups: readonly HomonymGroup[];
  readonly ambiguousGroupCount: number;
  readonly ambiguousOccurrenceCount: number;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function rowRefFor(rowPosition: number): string {
  return `row-${rowPosition}`;
}

function normalizeLabel(value: string): string {
  return cleanText(value).trim().toLowerCase();
}

function formatAddress(address: string | null): {
  address: string | null;
  addressLabel: string;
  hasAddress: boolean;
} {
  if (address === null) {
    return {
      address: null,
      addressLabel: NO_SERVER_ADDRESS_LABEL,
      hasAddress: false,
    };
  }
  const cleaned = cleanText(address).trim();
  if (cleaned.length === 0) {
    return {
      address: null,
      addressLabel: NO_SERVER_ADDRESS_LABEL,
      hasAddress: false,
    };
  }
  return {
    address: cleaned,
    addressLabel: cleaned,
    hasAddress: true,
  };
}

function toOccurrence(row: ImportRow, rowIndex: number): HomonymOccurrence {
  const rowPosition = rowIndex + 1;
  const rowRef = rowRefFor(rowPosition);
  if (row.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      rowIndex,
      rowPosition,
      rowRef,
      name: cleanText(row.name),
      repo: cleanText(row.repo),
      path: cleanText(row.path),
      commit: cleanText(row.commit),
    });
  }

  const resolvedAddress = formatAddress(row.address);
  return Object.freeze({
    kind: "tool",
    rowIndex,
    rowPosition,
    rowRef,
    name: cleanText(row.tool),
    server: cleanText(row.server),
    address: resolvedAddress.address,
    addressLabel: resolvedAddress.addressLabel,
    hasAddress: resolvedAddress.hasAddress,
    fingerprint: cleanText(row.fingerprint),
  });
}

function summarizeKinds(
  hasSkill: boolean,
  hasTool: boolean,
): HomonymKindSummary {
  if (hasSkill && hasTool) return "skill-and-tool";
  return hasSkill ? "skills-only" : "tools-only";
}

function kindSummaryLabel(kindSummary: HomonymKindSummary): string {
  if (kindSummary === "skill-and-tool") return "skill and tool";
  return kindSummary === "skills-only" ? "skills only" : "tools only";
}

/**
 * Group only ambiguous visible labels (exact matches and case variants) from a
 * valid import preview's rows, preserving original row positions and exact
 * identifying details. Returns null for invalid or failed import results.
 */
export function buildSkillToolHomonyms(
  result: ImportResult,
): SkillToolHomonymsSummary | null {
  if (result.status !== "preview") return null;

  const buckets = new Map<string, HomonymOccurrence[]>();
  for (const [rowIndex, row] of result.rows.entries()) {
    const occurrence = toOccurrence(row, rowIndex);
    const key = normalizeLabel(occurrence.name);
    const list = buckets.get(key);
    if (list === undefined) {
      buckets.set(key, [occurrence]);
    } else {
      list.push(occurrence);
    }
  }

  const groups: HomonymGroup[] = [];
  let ambiguousOccurrenceCount = 0;

  for (const [normalizedLabel, occurrences] of buckets.entries()) {
    if (occurrences.length < 2) continue;

    const displayLabels: string[] = [];
    const seenLabels = new Set<string>();
    let hasSkill = false;
    let hasTool = false;

    for (const occurrence of occurrences) {
      if (!seenLabels.has(occurrence.name)) {
        seenLabels.add(occurrence.name);
        displayLabels.push(occurrence.name);
      }
      if (occurrence.kind === "skill") {
        hasSkill = true;
      } else {
        hasTool = true;
      }
    }

    ambiguousOccurrenceCount += occurrences.length;
    groups.push(
      Object.freeze({
        normalizedLabel,
        displayLabels: Object.freeze(displayLabels),
        hasCaseVariants: displayLabels.length > 1,
        hasSkill,
        hasTool,
        kindSummary: summarizeKinds(hasSkill, hasTool),
        occurrences: Object.freeze(occurrences),
      }),
    );
  }

  return Object.freeze({
    readOnly: true,
    approval: "none",
    totalRows: result.rows.length,
    groups: Object.freeze(groups),
    ambiguousGroupCount: groups.length,
    ambiguousOccurrenceCount,
  });
}

function renderOccurrenceDetails(occurrence: HomonymOccurrence): ViewNode {
  if (occurrence.kind === "skill") {
    return el(
      "dl",
      {},
      el("dt", {}, "Repository"),
      el("dd", {}, el("code", {}, occurrence.repo)),
      el("dt", {}, "Folder"),
      el("dd", {}, el("code", {}, occurrence.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, occurrence.commit)),
    );
  }

  return el(
    "dl",
    {},
    el("dt", {}, "Server"),
    el("dd", {}, el("code", {}, occurrence.server)),
    el("dt", {}, "Address"),
    el(
      "dd",
      {},
      occurrence.hasAddress
        ? el("code", {}, occurrence.addressLabel)
        : occurrence.addressLabel,
    ),
    el("dt", {}, "Fingerprint"),
    el("dd", {}, el("code", {}, occurrence.fingerprint)),
  );
}

function renderOccurrenceRow(occurrence: HomonymOccurrence): ViewNode {
  return el(
    "tr",
    {},
    el("td", {}, `Row ${occurrence.rowPosition} (${occurrence.rowRef})`),
    el("td", {}, occurrence.kind),
    el("td", {}, el("code", {}, occurrence.name)),
    el("td", {}, renderOccurrenceDetails(occurrence)),
  );
}

function renderHomonymGroup(group: HomonymGroup): ViewNode {
  const labelText = group.displayLabels.join(" / ");
  const caseNote = group.hasCaseVariants
    ? ` Includes case variants (${group.displayLabels.join(", ")}).`
    : "";

  return el(
    "section",
    {},
    el(
      "h3",
      {},
      `${labelText} (${group.occurrences.length} rows, ${kindSummaryLabel(group.kindSummary)})`,
    ),
    el(
      "p",
      {},
      `These rows share the same visible label when compared case-insensitively.${caseNote}`,
    ),
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", {}, "Row"),
          el("th", {}, "Kind"),
          el("th", {}, "Label"),
          el("th", {}, "Exact source"),
        ),
      ),
      el("tbody", {}, ...group.occurrences.map(renderOccurrenceRow)),
    ),
  );
}

/**
 * Render a read-only section highlighting only ambiguous visible labels from a
 * valid import preview. Returns null for invalid or failed import results.
 */
export function importReviewSkillToolHomonymsSection(
  result: ImportResult,
): ViewElement | null {
  const summary = buildSkillToolHomonyms(result);
  if (summary === null) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Ambiguous visible names"),
    el(
      "p",
      {},
      "Only labels shared by two or more preview rows (including case variants) are grouped below. Review the exact repository, folder, and commit or server, address, and fingerprint for each row. This section is read-only and grants no approval or trust.",
    ),
  ];

  if (summary.groups.length === 0) {
    children.push(
      el(
        "p",
        {},
        "No ambiguous skill or tool names were found in this preview.",
      ),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${summary.ambiguousGroupCount} ambiguous ${summary.ambiguousGroupCount === 1 ? "group" : "groups"} covering ${summary.ambiguousOccurrenceCount} of ${summary.totalRows} preview rows.`,
      ),
      ...summary.groups.map(renderHomonymGroup),
    );
  }

  return el(
    "section",
    { "aria-label": "Ambiguous visible names" },
    ...children,
  );
}

/**
 * Build the import review view with the read-only ambiguous names section
 * inserted before the existing continue and cancel controls. Every original
 * review row and existing action behavior is preserved.
 */
export function importReviewSkillToolHomonymsView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") return base;

  const section = importReviewSkillToolHomonymsSection(result);
  if (section === null) return base;

  const body = [...base.body];
  const insertAt = Math.max(0, body.length - 2);
  body.splice(insertAt, 0, section);

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}
