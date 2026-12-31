/** Read-only comparison summary composed onto the current import review screen. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ImportRevisionField =
  "name" | "provider" | "commit" | "fingerprint" | "address";

export type ImportRevisionFieldChange = {
  readonly field: ImportRevisionField;
  readonly label: string;
  readonly before: string;
  readonly after: string;
};

export type ImportRevisionRowChange = "added" | "removed" | "revised";

export type ImportRevisionRowDiff = {
  readonly change: ImportRevisionRowChange;
  readonly kind: ImportRow["kind"];
  readonly identity: string;
  readonly label: string;
  readonly previous: ImportRow | null;
  readonly current: ImportRow | null;
  readonly fields: readonly ImportRevisionFieldChange[];
};

export type ImportRevisionComparison = {
  readonly status: "unchanged" | "changed";
  readonly sameBeltIdentity: boolean;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly previousBeltName: string;
  readonly previousBeltVersion: string;
  readonly added: readonly ImportRevisionRowDiff[];
  readonly removed: readonly ImportRevisionRowDiff[];
  readonly revised: readonly ImportRevisionRowDiff[];
  readonly unchangedCount: number;
};

export type ImportRevisionReviewOptions = ImportReviewScreenOptions & {
  /** Optional earlier preview to compare against the current preview. */
  previous?: ImportPreviewResult | null;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function normalizeAddress(address: string | null): string | null {
  if (address === null) return null;
  const trimmed = address.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function formatAddress(address: string | null): string {
  const normalized = normalizeAddress(address);
  return normalized === null ? "Address not provided" : cleanText(normalized);
}

function rowMatchKey(row: ImportRow): string {
  return row.kind === "skill"
    ? JSON.stringify(["skill", row.repo, row.path])
    : JSON.stringify(["tool", row.server, row.tool]);
}

function rowIdentityText(row: ImportRow): string {
  return row.kind === "skill"
    ? `${cleanText(row.repo)}/${cleanText(row.path)}`
    : `${cleanText(row.server)} / ${cleanText(row.tool)}`;
}

function rowLabelText(row: ImportRow): string {
  return row.kind === "skill" ? cleanText(row.name) : cleanText(row.tool);
}

function compareRows(
  previous: ImportRow,
  current: ImportRow,
): ImportRevisionFieldChange[] {
  const changes: ImportRevisionFieldChange[] = [];

  if (previous.kind === "skill" && current.kind === "skill") {
    if (previous.name !== current.name) {
      changes.push({
        field: "name",
        label: "Name",
        before: cleanText(previous.name),
        after: cleanText(current.name),
      });
    }
    if (previous.provider !== current.provider) {
      changes.push({
        field: "provider",
        label: "Provider",
        before: cleanText(previous.provider),
        after: cleanText(current.provider),
      });
    }
    if (previous.commit !== current.commit) {
      changes.push({
        field: "commit",
        label: "Commit",
        before: cleanText(previous.commit),
        after: cleanText(current.commit),
      });
    }
    return changes;
  }

  if (previous.kind === "tool" && current.kind === "tool") {
    const prevAddress = normalizeAddress(previous.address);
    const currAddress = normalizeAddress(current.address);
    if (prevAddress !== currAddress) {
      changes.push({
        field: "address",
        label: "Address",
        before: formatAddress(previous.address),
        after: formatAddress(current.address),
      });
    }
    if (previous.fingerprint !== current.fingerprint) {
      changes.push({
        field: "fingerprint",
        label: "Fingerprint",
        before: cleanText(previous.fingerprint),
        after: cleanText(current.fingerprint),
      });
    }
  }

  return changes;
}

function groupRows(rows: readonly ImportRow[]): Map<string, ImportRow[]> {
  const grouped = new Map<string, ImportRow[]>();
  for (const row of rows) {
    const key = rowMatchKey(row);
    const list = grouped.get(key);
    if (list === undefined) {
      grouped.set(key, [row]);
    } else {
      list.push(row);
    }
  }
  return grouped;
}

/** Compare two import previews using stable skill (repo, path) and tool (server, name) identities. */
export function compareImportPreviews(
  previous: ImportPreviewResult,
  current: ImportPreviewResult,
): ImportRevisionComparison {
  const prevByKey = groupRows(previous.rows);
  const currByKey = groupRows(current.rows);
  const allKeys = Array.from(
    new Set([...prevByKey.keys(), ...currByKey.keys()]),
  ).sort();

  const added: ImportRevisionRowDiff[] = [];
  const removed: ImportRevisionRowDiff[] = [];
  const revised: ImportRevisionRowDiff[] = [];
  let unchangedCount = 0;

  for (const key of allKeys) {
    const prevList = prevByKey.get(key) ?? [];
    const currList = currByKey.get(key) ?? [];

    const unmatchedPrev = [...prevList];
    const unmatchedCurr: ImportRow[] = [];

    // Pair exact matches first so reordering or duplicate entries never produce spurious diffs.
    for (const currRow of currList) {
      const matchIndex = unmatchedPrev.findIndex(
        (prevRow) => compareRows(prevRow, currRow).length === 0,
      );
      if (matchIndex !== -1) {
        unmatchedPrev.splice(matchIndex, 1);
        unchangedCount += 1;
      } else {
        unmatchedCurr.push(currRow);
      }
    }

    const pairCount = Math.min(unmatchedPrev.length, unmatchedCurr.length);
    for (let i = 0; i < pairCount; i += 1) {
      const prevRow = unmatchedPrev[i];
      const currRow = unmatchedCurr[i];
      const fields = compareRows(prevRow, currRow);
      if (fields.length === 0) {
        unchangedCount += 1;
      } else {
        revised.push({
          change: "revised",
          kind: currRow.kind,
          identity: rowIdentityText(currRow),
          label: rowLabelText(currRow),
          previous: prevRow,
          current: currRow,
          fields,
        });
      }
    }

    for (let i = pairCount; i < unmatchedPrev.length; i += 1) {
      const prevRow = unmatchedPrev[i];
      removed.push({
        change: "removed",
        kind: prevRow.kind,
        identity: rowIdentityText(prevRow),
        label: rowLabelText(prevRow),
        previous: prevRow,
        current: null,
        fields: [],
      });
    }

    for (let i = pairCount; i < unmatchedCurr.length; i += 1) {
      const currRow = unmatchedCurr[i];
      added.push({
        change: "added",
        kind: currRow.kind,
        identity: rowIdentityText(currRow),
        label: rowLabelText(currRow),
        previous: null,
        current: currRow,
        fields: [],
      });
    }
  }

  const sameBeltIdentity =
    previous.belt.name === current.belt.name &&
    previous.belt.version === current.belt.version;
  const status =
    added.length === 0 && removed.length === 0 && revised.length === 0
      ? "unchanged"
      : "changed";

  return {
    status,
    sameBeltIdentity,
    beltName: cleanText(current.belt.name),
    beltVersion: cleanText(current.belt.version),
    previousBeltName: cleanText(previous.belt.name),
    previousBeltVersion: cleanText(previous.belt.version),
    added,
    removed,
    revised,
    unchangedCount,
  };
}

function renderRowValues(row: ImportRow): ViewNode[] {
  if (row.kind === "skill") {
    return [
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(row.repo)),
      el("dt", {}, "Path"),
      el("dd", {}, cleanText(row.path)),
      el("dt", {}, "Commit"),
      el("dd", {}, el("code", {}, cleanText(row.commit))),
    ];
  }
  return [
    el("dt", {}, "Server"),
    el("dd", {}, cleanText(row.server)),
    el("dt", {}, "Address"),
    el("dd", {}, formatAddress(row.address)),
    el("dt", {}, "Fingerprint"),
    el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
  ];
}

function renderDiffItem(diff: ImportRevisionRowDiff): ViewNode {
  if (diff.change === "revised") {
    return el(
      "li",
      {},
      el(
        "p",
        {},
        el("strong", {}, `${diff.kind}: ${diff.label}`),
        ` (${diff.identity})`,
      ),
      el(
        "dl",
        {},
        ...diff.fields.flatMap((field) => [
          el("dt", {}, field.label),
          el(
            "dd",
            {},
            "Previous: ",
            el("code", {}, field.before),
            " Current: ",
            el("code", {}, field.after),
          ),
        ]),
      ),
    );
  }

  const row = diff.change === "added" ? diff.current : diff.previous;
  return el(
    "li",
    {},
    el(
      "p",
      {},
      el("strong", {}, `${diff.kind}: ${diff.label}`),
      ` (${diff.identity})`,
    ),
    ...(row === null ? [] : [el("dl", {}, ...renderRowValues(row))]),
  );
}

function renderDiffGroup(
  heading: string,
  items: readonly ImportRevisionRowDiff[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h4", {}, `${heading} (${items.length})`),
    el("ul", {}, ...items.map(renderDiffItem)),
  ];
}

function summaryText(comparison: ImportRevisionComparison): string {
  if (comparison.status === "unchanged") {
    return "No row changes from the previous preview.";
  }
  return `${comparison.added.length} added, ${comparison.removed.length} removed, ${comparison.revised.length} revised (${comparison.unchangedCount} unchanged).`;
}

function buildComparisonSection(
  comparison: ImportRevisionComparison,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Changes from previous preview"),
    el("p", {}, summaryText(comparison)),
  ];

  if (comparison.sameBeltIdentity && comparison.status === "changed") {
    children.push(
      el(
        "p",
        {},
        `Same belt name and version (${comparison.beltName} ${comparison.beltVersion}), reopened with changed contents. This summary is read-only.`,
      ),
    );
  } else if (!comparison.sameBeltIdentity) {
    children.push(
      el(
        "p",
        {},
        `Previous preview was ${comparison.previousBeltName} ${comparison.previousBeltVersion}; current preview is ${comparison.beltName} ${comparison.beltVersion}. This summary is read-only.`,
      ),
    );
  }

  children.push(
    ...renderDiffGroup("Added", comparison.added),
    ...renderDiffGroup("Removed", comparison.removed),
    ...renderDiffGroup("Revised", comparison.revised),
  );

  return el(
    "section",
    { "aria-label": "Changes from previous preview" },
    ...children,
  );
}

function insertSummaryBeforePreviewTable(
  body: readonly ViewNode[],
  summary: ViewElement,
): ViewNode[] {
  const next = [...body];
  const insertAt = next.findIndex(
    (node) =>
      typeof node !== "string" &&
      (node.tag === "h3" ||
        node.tag === "form" ||
        (node.tag === "p" &&
          node.children.length === 1 &&
          node.children[0] === "No items listed in this belt.")),
  );
  if (insertAt === -1) {
    next.push(summary);
  } else {
    next.splice(insertAt, 0, summary);
  }
  return next;
}

/** Compose the full current import review with a read-only comparison against a previous preview. */
export function importRevisionReviewView(
  current: ImportResult,
  options?: ImportRevisionReviewOptions,
): PickerView {
  const base = importReviewView(current, options);
  const previous = options?.previous;
  if (
    current.status !== "preview" ||
    previous === undefined ||
    previous === null
  ) {
    return base;
  }

  const comparison = compareImportPreviews(previous, current);
  const section = buildComparisonSection(comparison);
  const announcementParts = [base.announcement, summaryText(comparison)].filter(
    (part): part is string => part !== null && part.length > 0,
  );

  return {
    title: base.title,
    body: insertSummaryBeforePreviewTable(base.body, section),
    announcement: announcementParts.join(" "),
  };
}

/** Validate a cancel or continue submission against the current preview binding, preserving comparison context on refresh or cancel. */
export function readImportRevisionReviewAction(
  values: ActionValues,
  current: ImportResult,
  options?: ImportRevisionReviewOptions,
): ImportReviewActionResult {
  const result = readImportReviewAction(values, current, options);
  if (result.status === "continue") {
    return result;
  }
  const previous = options?.previous;
  if (
    current.status !== "preview" ||
    previous === undefined ||
    previous === null
  ) {
    return result;
  }
  return {
    ...result,
    view: importRevisionReviewView(current, {
      ...options,
      notice: result.message,
    }),
  };
}

export { importPreviewBinding };
