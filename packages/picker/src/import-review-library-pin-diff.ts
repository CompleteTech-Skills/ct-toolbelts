/**
 * Read-only pin comparison between a local import preview and a user-selected
 * library belt. Uses the actual preview rows and parses the library entry text
 * locally with readBelt. Pairs skills by (repo, path) and tools by (server,
 * tool), even when the two belts have different names. Never infers trust,
 * stores, loads, approves, downloads, or contacts anything.
 */

import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt, type Belt } from "../../core/src/belt-reader.ts";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_LIBRARY_PIN_DIFF_CANCEL_ACTION =
  "import-library-pin-diff-cancel";

export type SkillPinRow = Extract<ImportRow, { kind: "skill" }>;
export type ToolPinRow = Extract<ImportRow, { kind: "tool" }>;

export type SkillPinChangeKind =
  "commit-only" | "label-only" | "commit-and-label";

export type ToolPinChangeKind =
  "address-only" | "fingerprint-only" | "fingerprint-and-address";

export type SkillPinChange = {
  readonly kind: "skill";
  readonly changeKind: SkillPinChangeKind;
  readonly repo: string;
  readonly path: string;
  readonly previewName: string;
  readonly libraryName: string;
  readonly nameChanged: boolean;
  readonly previewProvider: string;
  readonly libraryProvider: string;
  readonly providerChanged: boolean;
  readonly previewCommit: string;
  readonly libraryCommit: string;
  readonly commitChanged: boolean;
};

export type ToolPinChange = {
  readonly kind: "tool";
  readonly changeKind: ToolPinChangeKind;
  readonly server: string;
  readonly tool: string;
  readonly previewFingerprint: string;
  readonly libraryFingerprint: string;
  readonly fingerprintChanged: boolean;
  readonly previewAddress: string | null;
  readonly libraryAddress: string | null;
  readonly addressChanged: boolean;
};

export type PinDiffChange = SkillPinChange | ToolPinChange;

export type PinDiffDuplicate = {
  readonly kind: ImportRow["kind"];
  readonly side: "preview" | "library";
  readonly label: string;
  readonly count: number;
};

export type PinDiffUnavailableReason =
  | "preview-not-available"
  | "no-library-belt-selected"
  | "library-belt-unreadable"
  | "library-entry-mismatch";

export type PinDiffSides = {
  readonly previewBeltName: string;
  readonly previewBeltVersion: string;
  readonly libraryBeltName: string;
  readonly libraryBeltVersion: string;
  readonly libraryEntryId: string;
  readonly libraryOrigin: BeltOrigin;
  readonly libraryStoredAt: string;
  readonly beltNamesDiffer: boolean;
};

export type PinDiffSummary = {
  readonly sharedExactCount: number;
  readonly changedCount: number;
  readonly addressOnlyToolChangeCount: number;
  readonly fingerprintChangedToolCount: number;
  readonly previewOnlyCount: number;
  readonly libraryOnlyCount: number;
};

export type ImportLibraryPinDiffResult =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly infersTrust: false;
      readonly sides: PinDiffSides;
      readonly sharedExact: readonly ImportRow[];
      readonly changed: readonly PinDiffChange[];
      readonly previewOnly: readonly ImportRow[];
      readonly libraryOnly: readonly ImportRow[];
      readonly summary: PinDiffSummary;
    }
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly infersTrust: false;
      readonly reason: PinDiffUnavailableReason;
      readonly message: string;
      readonly problemCount: number;
      readonly sharedExact: readonly [];
      readonly changed: readonly [];
      readonly previewOnly: readonly [];
      readonly libraryOnly: readonly [];
    }
  | {
      readonly status: "ambiguous";
      readonly readOnly: true;
      readonly infersTrust: false;
      readonly message: string;
      readonly duplicates: readonly PinDiffDuplicate[];
      readonly sharedExact: readonly [];
      readonly changed: readonly [];
      readonly previewOnly: readonly [];
      readonly libraryOnly: readonly [];
    };

export type ImportLibraryPinDiffActionResult =
  | {
      readonly status: "cancelled";
      readonly message: string;
      readonly preview: ImportResult;
      readonly view: PickerView;
    }
  | {
      readonly status: "refreshed";
      readonly reason: "invalid-action";
      readonly message: string;
      readonly view: PickerView;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

function copyRow(row: ImportRow): ImportRow {
  if (row.kind === "skill") {
    return {
      kind: "skill",
      name: row.name,
      provider: row.provider,
      repo: row.repo,
      path: row.path,
      commit: row.commit,
    };
  }
  return {
    kind: "tool",
    server: row.server,
    tool: row.tool,
    fingerprint: row.fingerprint,
    address: row.address,
  };
}

export function beltToRows(belt: Belt): ImportRow[] {
  const rows: ImportRow[] = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      const provider = item.repo.split("/")[1] ?? "";
      rows.push({
        kind: "skill",
        name: item.name,
        provider,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  return rows;
}

function pairKey(row: ImportRow): string {
  if (row.kind === "skill") {
    return JSON.stringify(["skill", row.repo, row.path]);
  }
  return JSON.stringify(["tool", row.server, row.tool]);
}

function duplicateLabel(row: ImportRow): string {
  if (row.kind === "skill") {
    return `${row.repo}/${row.path}`;
  }
  return `${row.server} / ${row.tool}`;
}

function indexRows(
  rows: readonly ImportRow[],
  side: "preview" | "library",
): {
  readonly map: Map<string, ImportRow>;
  readonly duplicates: PinDiffDuplicate[];
} {
  const map = new Map<string, ImportRow>();
  const counts = new Map<
    string,
    { kind: ImportRow["kind"]; label: string; count: number }
  >();

  for (const row of rows) {
    const key = pairKey(row);
    const existing = counts.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    counts.set(key, {
      kind: row.kind,
      label: duplicateLabel(row),
      count: 1,
    });
    map.set(key, copyRow(row));
  }

  const duplicates: PinDiffDuplicate[] = [];
  for (const entry of counts.values()) {
    if (entry.count > 1) {
      duplicates.push({
        kind: entry.kind,
        side,
        label: entry.label,
        count: entry.count,
      });
    }
  }
  return { map, duplicates };
}

function compareRows(left: ImportRow, right: ImportRow): number {
  if (left.kind !== right.kind) {
    return compareCodeUnits(left.kind, right.kind);
  }
  if (left.kind === "skill" && right.kind === "skill") {
    return (
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.path, right.path) ||
      compareCodeUnits(left.name, right.name) ||
      compareCodeUnits(left.commit, right.commit)
    );
  }
  const lt = left as ToolPinRow;
  const rt = right as ToolPinRow;
  return (
    compareCodeUnits(lt.server, rt.server) ||
    compareCodeUnits(lt.tool, rt.tool) ||
    compareCodeUnits(lt.address ?? "", rt.address ?? "") ||
    compareCodeUnits(lt.fingerprint, rt.fingerprint)
  );
}

function compareChanges(left: PinDiffChange, right: PinDiffChange): number {
  if (left.kind !== right.kind) {
    return compareCodeUnits(left.kind, right.kind);
  }
  if (left.kind === "skill" && right.kind === "skill") {
    return (
      compareCodeUnits(left.repo, right.repo) ||
      compareCodeUnits(left.path, right.path)
    );
  }
  const lt = left as ToolPinChange;
  const rt = right as ToolPinChange;
  return (
    compareCodeUnits(lt.server, rt.server) || compareCodeUnits(lt.tool, rt.tool)
  );
}

function compareDuplicates(
  left: PinDiffDuplicate,
  right: PinDiffDuplicate,
): number {
  return (
    compareCodeUnits(left.side, right.side) ||
    compareCodeUnits(left.kind, right.kind) ||
    compareCodeUnits(left.label, right.label)
  );
}

function unavailableResult(
  reason: PinDiffUnavailableReason,
  message: string,
  problemCount = 0,
): ImportLibraryPinDiffResult {
  return {
    status: "unavailable",
    readOnly: true,
    infersTrust: false,
    reason,
    message,
    problemCount,
    sharedExact: [],
    changed: [],
    previewOnly: [],
    libraryOnly: [],
  };
}

function isPreviewResult(result: ImportResult): result is ImportPreviewResult {
  return (
    result !== null &&
    typeof result === "object" &&
    result.status === "preview" &&
    Array.isArray(result.rows) &&
    result.belt !== null &&
    typeof result.belt === "object"
  );
}

function isValidOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

/**
 * Compare a local import preview against a user-selected library belt.
 * Uses preview.rows directly and parses libraryEntry.text with readBelt.
 */
export function compareImportPreviewWithLibraryBelt(
  preview: ImportResult,
  libraryEntry: LibraryEntry | null | undefined,
): ImportLibraryPinDiffResult {
  if (!isPreviewResult(preview)) {
    return unavailableResult(
      "preview-not-available",
      "Comparison is unavailable because there is no valid import preview to compare.",
    );
  }

  if (libraryEntry === null || libraryEntry === undefined) {
    return unavailableResult(
      "no-library-belt-selected",
      "Comparison is unavailable because no library belt is selected.",
    );
  }

  if (
    typeof libraryEntry !== "object" ||
    typeof libraryEntry.text !== "string" ||
    typeof libraryEntry.name !== "string" ||
    typeof libraryEntry.version !== "string" ||
    typeof libraryEntry.id !== "string" ||
    typeof libraryEntry.storedAt !== "string" ||
    !isValidOrigin(libraryEntry.origin)
  ) {
    return unavailableResult(
      "library-belt-unreadable",
      "Comparison is unavailable because the selected library entry is incomplete or unreadable.",
    );
  }

  const mode = libraryEntry.origin === "saved" ? "local" : "portable";
  const parsedLibrary = readBelt(libraryEntry.text, mode);
  if (!parsedLibrary.ok) {
    const count = parsedLibrary.problems.length;
    return unavailableResult(
      "library-belt-unreadable",
      count === 0
        ? "Comparison is unavailable because the selected library belt could not be parsed."
        : `Comparison is unavailable because the selected library belt has ${count} validation ${count === 1 ? "problem" : "problems"}.`,
      count,
    );
  }

  if (
    parsedLibrary.belt.name !== libraryEntry.name ||
    parsedLibrary.belt.version !== libraryEntry.version
  ) {
    return unavailableResult(
      "library-entry-mismatch",
      "Comparison is unavailable because the library entry metadata does not match the parsed belt text.",
    );
  }

  const libraryRows = beltToRows(parsedLibrary.belt);
  const previewIndex = indexRows(preview.rows, "preview");
  const libraryIndex = indexRows(libraryRows, "library");
  const duplicates = [
    ...previewIndex.duplicates,
    ...libraryIndex.duplicates,
  ].sort(compareDuplicates);

  if (duplicates.length > 0) {
    return {
      status: "ambiguous",
      readOnly: true,
      infersTrust: false,
      message:
        "Comparison cannot safely pair duplicate entries tied to the same folder or server tool.",
      duplicates,
      sharedExact: [],
      changed: [],
      previewOnly: [],
      libraryOnly: [],
    };
  }

  const sharedExact: ImportRow[] = [];
  const changed: PinDiffChange[] = [];
  const previewOnly: ImportRow[] = [];
  const libraryOnly: ImportRow[] = [];
  let addressOnlyToolChangeCount = 0;
  let fingerprintChangedToolCount = 0;

  for (const [key, previewRow] of previewIndex.map.entries()) {
    const libraryRow = libraryIndex.map.get(key);
    if (!libraryRow) {
      previewOnly.push(previewRow);
      continue;
    }

    if (previewRow.kind === "skill" && libraryRow.kind === "skill") {
      const commitChanged = previewRow.commit !== libraryRow.commit;
      const nameChanged = previewRow.name !== libraryRow.name;
      const providerChanged = previewRow.provider !== libraryRow.provider;

      if (!commitChanged && !nameChanged && !providerChanged) {
        sharedExact.push(previewRow);
      } else {
        const changeKind: SkillPinChangeKind =
          commitChanged && (nameChanged || providerChanged)
            ? "commit-and-label"
            : commitChanged
              ? "commit-only"
              : "label-only";
        changed.push({
          kind: "skill",
          changeKind,
          repo: previewRow.repo,
          path: previewRow.path,
          previewName: previewRow.name,
          libraryName: libraryRow.name,
          nameChanged,
          previewProvider: previewRow.provider,
          libraryProvider: libraryRow.provider,
          providerChanged,
          previewCommit: previewRow.commit,
          libraryCommit: libraryRow.commit,
          commitChanged,
        });
      }
      continue;
    }

    const pTool = previewRow as ToolPinRow;
    const lTool = libraryRow as ToolPinRow;
    const fingerprintChanged = pTool.fingerprint !== lTool.fingerprint;
    const addressChanged = pTool.address !== lTool.address;

    if (!fingerprintChanged && !addressChanged) {
      sharedExact.push(pTool);
    } else {
      const changeKind: ToolPinChangeKind =
        fingerprintChanged && addressChanged
          ? "fingerprint-and-address"
          : fingerprintChanged
            ? "fingerprint-only"
            : "address-only";
      if (changeKind === "address-only") {
        addressOnlyToolChangeCount += 1;
      } else {
        fingerprintChangedToolCount += 1;
      }
      changed.push({
        kind: "tool",
        changeKind,
        server: pTool.server,
        tool: pTool.tool,
        previewFingerprint: pTool.fingerprint,
        libraryFingerprint: lTool.fingerprint,
        fingerprintChanged,
        previewAddress: pTool.address,
        libraryAddress: lTool.address,
        addressChanged,
      });
    }
  }

  for (const [key, libraryRow] of libraryIndex.map.entries()) {
    if (!previewIndex.map.has(key)) {
      libraryOnly.push(libraryRow);
    }
  }

  sharedExact.sort(compareRows);
  changed.sort(compareChanges);
  previewOnly.sort(compareRows);
  libraryOnly.sort(compareRows);

  const previewBeltName = preview.belt.name;
  const libraryBeltName = parsedLibrary.belt.name;

  return {
    status: "compared",
    readOnly: true,
    infersTrust: false,
    sides: {
      previewBeltName,
      previewBeltVersion: preview.belt.version,
      libraryBeltName,
      libraryBeltVersion: parsedLibrary.belt.version,
      libraryEntryId: libraryEntry.id,
      libraryOrigin: libraryEntry.origin,
      libraryStoredAt: libraryEntry.storedAt,
      beltNamesDiffer: previewBeltName !== libraryBeltName,
    },
    sharedExact,
    changed,
    previewOnly,
    libraryOnly,
    summary: {
      sharedExactCount: sharedExact.length,
      changedCount: changed.length,
      addressOnlyToolChangeCount,
      fingerprintChangedToolCount,
      previewOnlyCount: previewOnly.length,
      libraryOnlyCount: libraryOnly.length,
    },
  };
}

function renderRowItem(row: ImportRow, label: string): ViewNode {
  if (row.kind === "skill") {
    return el(
      "li",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Status"),
        el("dd", {}, label),
        el("dt", {}, "Kind"),
        el("dd", {}, "skill"),
        el("dt", {}, "Name"),
        el("dd", {}, cleanText(row.name)),
        el("dt", {}, "Provider"),
        el("dd", {}, cleanText(row.provider)),
        el("dt", {}, "Repository"),
        el("dd", {}, cleanText(row.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, cleanText(row.path)),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, cleanText(row.commit))),
      ),
    );
  }

  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Status"),
      el("dd", {}, label),
      el("dt", {}, "Kind"),
      el("dd", {}, "tool"),
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(row.server)),
      el("dt", {}, "Tool"),
      el("dd", {}, cleanText(row.tool)),
      el("dt", {}, "Address"),
      el("dd", {}, formatAddress(row.address)),
      el("dt", {}, "Fingerprint"),
      el("dd", {}, el("code", {}, cleanText(row.fingerprint))),
    ),
  );
}

function renderChangedItem(entry: PinDiffChange): ViewNode {
  if (entry.kind === "skill") {
    const statusText =
      entry.changeKind === "commit-only"
        ? "Changed skill pin (different commit)"
        : entry.changeKind === "label-only"
          ? "Skill label changed (commit unchanged)"
          : "Changed skill pin and label";

    const details: ViewNode[] = [
      el("dt", {}, "Status"),
      el("dd", {}, statusText),
      el("dt", {}, "Kind"),
      el("dd", {}, "skill"),
      el("dt", {}, "Repository"),
      el("dd", {}, cleanText(entry.repo)),
      el("dt", {}, "Folder"),
      el("dd", {}, cleanText(entry.path)),
      el("dt", {}, "Import preview label"),
      el("dd", {}, cleanText(entry.previewName)),
      el("dt", {}, "Library belt label"),
      el("dd", {}, cleanText(entry.libraryName)),
    ];

    if (entry.providerChanged) {
      details.push(
        el("dt", {}, "Import preview provider"),
        el("dd", {}, cleanText(entry.previewProvider)),
        el("dt", {}, "Library belt provider"),
        el("dd", {}, cleanText(entry.libraryProvider)),
      );
    }

    details.push(
      el("dt", {}, "Import preview commit"),
      el("dd", {}, el("code", {}, cleanText(entry.previewCommit))),
      el("dt", {}, "Library belt commit"),
      el("dd", {}, el("code", {}, cleanText(entry.libraryCommit))),
    );

    return el("li", {}, el("dl", {}, ...details));
  }

  const statusText =
    entry.changeKind === "address-only"
      ? "Address changed; tool definition unchanged"
      : entry.changeKind === "fingerprint-only"
        ? "Tool definition changed; address unchanged"
        : "Tool definition and address changed";

  return el(
    "li",
    {},
    el(
      "dl",
      {},
      el("dt", {}, "Status"),
      el("dd", {}, statusText),
      el("dt", {}, "Kind"),
      el("dd", {}, "tool"),
      el("dt", {}, "Server"),
      el("dd", {}, cleanText(entry.server)),
      el("dt", {}, "Tool"),
      el("dd", {}, cleanText(entry.tool)),
      el("dt", {}, "Import preview address"),
      el("dd", {}, formatAddress(entry.previewAddress)),
      el("dt", {}, "Library belt address"),
      el("dd", {}, formatAddress(entry.libraryAddress)),
      el("dt", {}, "Import preview fingerprint"),
      el("dd", {}, el("code", {}, cleanText(entry.previewFingerprint))),
      el("dt", {}, "Library belt fingerprint"),
      el("dd", {}, el("code", {}, cleanText(entry.libraryFingerprint))),
    ),
  );
}

/**
 * Render a strictly read-only section comparing the import preview against
 * the selected library belt. Contains no forms, buttons, links, or trust claims.
 */
export function importLibraryPinDiffSection(
  comparison: ImportLibraryPinDiffResult,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Compare import preview with library belt"),
  ];

  if (comparison.status === "unavailable") {
    children.push(
      el("p", { class: "error" }, cleanText(comparison.message)),
      el(
        "p",
        {},
        "This comparison is read-only. Nothing was inferred as trusted, stored, loaded, or contacted.",
      ),
    );
    return el(
      "section",
      { "aria-label": "Library belt pin comparison" },
      ...children,
    );
  }

  if (comparison.status === "ambiguous") {
    children.push(
      el("p", { class: "error" }, cleanText(comparison.message)),
      el(
        "ul",
        {},
        ...comparison.duplicates.map((dup) =>
          el(
            "li",
            {},
            `${dup.side} ${dup.kind}: ${cleanText(dup.label)} (${dup.count} entries)`,
          ),
        ),
      ),
      el(
        "p",
        {},
        "This comparison is read-only. Nothing was inferred as trusted, stored, loaded, or contacted.",
      ),
    );
    return el(
      "section",
      { "aria-label": "Library belt pin comparison" },
      ...children,
    );
  }

  const { sides, summary } = comparison;
  children.push(
    el(
      "dl",
      {},
      el("dt", {}, "Import preview belt"),
      el(
        "dd",
        {},
        `${cleanText(sides.previewBeltName)} ${cleanText(sides.previewBeltVersion)}`,
      ),
      el("dt", {}, "Library belt"),
      el(
        "dd",
        {},
        `${cleanText(sides.libraryBeltName)} ${cleanText(sides.libraryBeltVersion)} (${cleanText(sides.libraryOrigin)})`,
      ),
      el("dt", {}, "Library stored at"),
      el("dd", {}, cleanText(sides.libraryStoredAt)),
    ),
  );

  if (sides.beltNamesDiffer) {
    children.push(
      el(
        "p",
        {},
        `Belt names differ: comparing import preview "${cleanText(sides.previewBeltName)}" against library belt "${cleanText(sides.libraryBeltName)}".`,
      ),
    );
  }

  children.push(
    el(
      "p",
      {},
      `Summary: ${summary.sharedExactCount} shared exact, ${summary.changedCount} changed, ${summary.previewOnlyCount} only in import preview, ${summary.libraryOnlyCount} only in library belt.`,
    ),
  );

  if (summary.addressOnlyToolChangeCount > 0) {
    children.push(
      el(
        "p",
        {},
        `${summary.addressOnlyToolChangeCount} tool ${summary.addressOnlyToolChangeCount === 1 ? "entry has" : "entries have"} an address change with an unchanged tool definition.`,
      ),
    );
  }

  if (comparison.sharedExact.length > 0) {
    children.push(
      el("h4", {}, `Shared exact pins (${comparison.sharedExact.length})`),
      el(
        "ul",
        {},
        ...comparison.sharedExact.map((row) =>
          renderRowItem(row, "Shared exact pin"),
        ),
      ),
    );
  }

  if (comparison.changed.length > 0) {
    children.push(
      el("h4", {}, `Changed pins (${comparison.changed.length})`),
      el("ul", {}, ...comparison.changed.map(renderChangedItem)),
    );
  }

  if (comparison.previewOnly.length > 0) {
    children.push(
      el("h4", {}, `Only in import preview (${comparison.previewOnly.length})`),
      el(
        "ul",
        {},
        ...comparison.previewOnly.map((row) =>
          renderRowItem(row, "Only in import preview"),
        ),
      ),
    );
  }

  if (comparison.libraryOnly.length > 0) {
    children.push(
      el("h4", {}, `Only in library belt (${comparison.libraryOnly.length})`),
      el(
        "ul",
        {},
        ...comparison.libraryOnly.map((row) =>
          renderRowItem(row, "Only in library belt"),
        ),
      ),
    );
  }

  children.push(
    el(
      "p",
      {},
      "This comparison is read-only. Matching pins do not mean either belt is trusted, approved, or safe. Nothing was stored, loaded, or contacted.",
    ),
  );

  return el(
    "section",
    { "aria-label": "Library belt pin comparison" },
    ...children,
  );
}

/**
 * Build a PickerView displaying the read-only comparison between a local
 * import preview and a user-selected library belt, with a cancel action that
 * returns to the untouched import preview.
 */
export function importLibraryPinDiffView(
  preview: ImportResult,
  libraryEntry: LibraryEntry | null | undefined,
  options?: ImportReviewScreenOptions,
): PickerView {
  const comparison = compareImportPreviewWithLibraryBelt(preview, libraryEntry);
  const body: ViewNode[] = [];
  if (
    typeof options?.notice === "string" &&
    cleanText(options.notice.trim()).length > 0
  ) {
    body.push(el("p", {}, cleanText(options.notice.trim())));
  }

  body.push(
    importLibraryPinDiffSection(comparison),
    actionForm(
      IMPORT_LIBRARY_PIN_DIFF_CANCEL_ACTION,
      {},
      el("button", { type: "submit" }, "Back to import preview"),
    ),
  );

  const announcement =
    comparison.status === "compared"
      ? `Pin comparison ready: ${comparison.summary.sharedExactCount} shared exact, ${comparison.summary.changedCount} changed, ${comparison.summary.previewOnlyCount} only in import preview, ${comparison.summary.libraryOnlyCount} only in library belt.`
      : "Pin comparison unavailable.";

  return {
    title: "Library belt pin comparison",
    body,
    announcement,
  };
}

/**
 * Handle cancelling the library pin comparison back to the untouched import
 * preview. Refuses any other action without side effects.
 */
export function readImportLibraryPinDiffAction(
  values: ActionValues,
  preview: ImportResult,
  libraryEntry: LibraryEntry | null | undefined,
  options?: ImportReviewScreenOptions,
): ImportLibraryPinDiffActionResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted action is not valid.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: importLibraryPinDiffView(preview, libraryEntry, {
        ...options,
        notice: message,
      }),
    };
  }

  const action = nonblankSingleValue(values, "action");
  if (action === IMPORT_LIBRARY_PIN_DIFF_CANCEL_ACTION) {
    const message =
      "Returned to the untouched import preview. Nothing was stored, loaded, or contacted.";
    return {
      status: "cancelled",
      message,
      preview,
      view: importReviewView(preview, options),
    };
  }

  const message = "The submitted action is not valid.";
  return {
    status: "refreshed",
    reason: "invalid-action",
    message,
    view: importLibraryPinDiffView(preview, libraryEntry, {
      ...options,
      notice: message,
    }),
  };
}
