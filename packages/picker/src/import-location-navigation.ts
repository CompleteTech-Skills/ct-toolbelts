/** Read-only navigation from an import review preview to each item's manifest location. */

import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  buildImportSourceLocations,
  importSourceLocationsSection,
} from "./import-review-source-locations.ts";
import { importToolLocationsSection } from "./import-tool-locations.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const IMPORT_LOCATION_OPEN_ACTION = "import-location-open";
export const IMPORT_LOCATION_RETURN_ACTION = "import-location-return";

export type ImportLocationKind = "skill" | "tool";

export type ImportSkillLocationEntry = {
  readonly kind: "skill";
  readonly previewId: string;
  /** Zero-based position in belt.items. */
  readonly itemIndex: number;
  /** One-based position in belt.items. */
  readonly itemOrdinal: number;
  /** Zero-based position in the flattened preview.rows array. */
  readonly rowIndex: number;
  /** One-based position in the flattened preview.rows array. */
  readonly rowPosition: number;
  /** Stable flattened row reference independent of display names. */
  readonly rowRef: string;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly foundOn: readonly string[];
  readonly foundOnLabel: string;
  readonly hasFoundOn: boolean;
  readonly totalItems: number;
  readonly totalRows: number;
  /** Inspecting locations never grants approval or trust. */
  readonly approval: "none";
};

export type ImportToolLocationEntry = {
  readonly kind: "tool";
  readonly previewId: string;
  /** Zero-based position in belt.items. */
  readonly itemIndex: number;
  /** One-based position in belt.items. */
  readonly itemOrdinal: number;
  /** Zero-based position inside belt.items[itemIndex].tools. */
  readonly toolIndex: number;
  /** One-based position inside belt.items[itemIndex].tools. */
  readonly toolOrdinal: number;
  /** Total number of tools declared on this server item. */
  readonly serverToolCount: number;
  /** Zero-based position in the flattened preview.rows array. */
  readonly rowIndex: number;
  /** One-based position in the flattened preview.rows array. */
  readonly rowPosition: number;
  /** Stable flattened row reference independent of display names. */
  readonly rowRef: string;
  readonly server: string;
  readonly tool: string;
  readonly address: string | null;
  readonly fingerprint: string;
  readonly totalItems: number;
  readonly totalRows: number;
  /** Inspecting locations never grants approval or trust. */
  readonly approval: "none";
};

export type ImportLocationEntry =
  ImportSkillLocationEntry | ImportToolLocationEntry;

export type ImportLocationIndex = {
  readonly previewId: string;
  readonly totalItems: number;
  readonly totalRows: number;
  readonly entries: readonly ImportLocationEntry[];
  readonly approval: "none";
};

export type ImportLocationTarget =
  | {
      readonly kind: "skill";
      readonly itemIndex: number;
      readonly rowIndex: number;
    }
  | {
      readonly kind: "tool";
      readonly itemIndex: number;
      readonly toolIndex: number;
      readonly rowIndex: number;
    };

export type ImportLocationNavigationOptions = {
  /** Optional explicit preview token binding navigation actions to one preview revision. */
  previewId?: string;
  /** Optional notice shown above the view body. */
  notice?: string | null;
};

export type ImportLocationOpenResult =
  | {
      readonly status: "opened";
      readonly previewId: string;
      readonly entry: ImportLocationEntry;
      readonly target: ImportLocationTarget;
    }
  | {
      readonly status: "refused";
      readonly reason:
        | "invalid-action"
        | "not-previewable"
        | "invalid-preview-binding"
        | "invalid-target"
        | "unknown-target";
      readonly message: string;
    };

export type ImportLocationReturnResult =
  | {
      readonly status: "returned";
      readonly previewId: string;
    }
  | {
      readonly status: "refused";
      readonly reason:
        "invalid-action" | "not-previewable" | "invalid-preview-binding";
      readonly message: string;
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function displayAddress(address: string | null): string {
  return address === null || address.trim().length === 0
    ? "Address not provided"
    : cleanText(address);
}

function nonblankSingleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  const value = entry[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

function nonNegativeIntValue(values: ActionValues, key: string): number | null {
  const raw = nonblankSingleValue(values, key);
  if (raw === null || !/^\d+$/u.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function noticeNodes(notice: string | null | undefined): ViewNode[] {
  if (typeof notice !== "string") return [];
  const cleaned = cleanText(notice.trim());
  return cleaned.length > 0 ? [el("p", {}, cleaned)] : [];
}

function resolvePreviewId(
  defaultPreviewId: string,
  options?: ImportLocationNavigationOptions,
): string {
  if (options?.previewId !== undefined && options.previewId.trim().length > 0) {
    return options.previewId;
  }
  return defaultPreviewId;
}

function targetFromEntry(entry: ImportLocationEntry): ImportLocationTarget {
  if (entry.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      itemIndex: entry.itemIndex,
      rowIndex: entry.rowIndex,
    });
  }
  return Object.freeze({
    kind: "tool",
    itemIndex: entry.itemIndex,
    toolIndex: entry.toolIndex,
    rowIndex: entry.rowIndex,
  });
}

function hiddenTargetFields(
  previewId: string,
  entry: ImportLocationEntry,
): Record<string, string> {
  if (entry.kind === "skill") {
    return {
      previewId,
      kind: "skill",
      itemIndex: String(entry.itemIndex),
      rowIndex: String(entry.rowIndex),
    };
  }
  return {
    previewId,
    kind: "tool",
    itemIndex: String(entry.itemIndex),
    toolIndex: String(entry.toolIndex),
    rowIndex: String(entry.rowIndex),
  };
}

/**
 * Build a frozen manifest-to-preview location index for the exact supplied preview.
 * Reuses buildImportSourceLocations so belt items and flattened preview rows are
 * verified together without re-reading or contacting any source.
 * Returns null for invalid or failed import results.
 */
export function buildImportLocationIndex(
  result: ImportResult,
  options?: ImportLocationNavigationOptions,
): ImportLocationIndex | null {
  const sourceSummary = buildImportSourceLocations(result);
  if (sourceSummary === null || result.status !== "preview") return null;

  const previewId = resolvePreviewId(sourceSummary.previewId, options);
  const skillsByItemIndex = new Map(
    sourceSummary.skills.map((skill) => [skill.itemIndex, skill]),
  );

  const entries: ImportLocationEntry[] = [];
  let rowIndex = 0;

  for (const [itemIndex, item] of result.belt.items.entries()) {
    const itemOrdinal = itemIndex + 1;
    if (item.kind === "skill") {
      const skill = skillsByItemIndex.get(itemIndex);
      if (skill === undefined) {
        throw new TypeError(
          `Source location summary is missing skill item ${itemIndex} (${item.name}).`,
        );
      }
      entries.push(
        Object.freeze({
          kind: "skill",
          previewId,
          itemIndex: skill.itemIndex,
          itemOrdinal,
          rowIndex: skill.rowIndex,
          rowPosition: skill.rowPosition,
          rowRef: skill.rowRef,
          name: skill.name,
          provider: skill.provider,
          repo: skill.repo,
          path: skill.path,
          commit: skill.commit,
          foundOn: skill.foundOn,
          foundOnLabel: skill.foundOnLabel,
          hasFoundOn: skill.hasFoundOn,
          totalItems: sourceSummary.totalItems,
          totalRows: sourceSummary.totalRows,
          approval: "none",
        }),
      );
      rowIndex += 1;
      continue;
    }

    const serverToolCount = item.tools.length;
    for (let toolIndex = 0; toolIndex < serverToolCount; toolIndex++) {
      const row = result.rows[rowIndex];
      if (row === undefined || row.kind !== "tool") {
        throw new TypeError(
          `Preview row ${rowIndex} does not match tool item ${itemIndex}.`,
        );
      }
      const rowPosition = rowIndex + 1;
      entries.push(
        Object.freeze({
          kind: "tool",
          previewId,
          itemIndex,
          itemOrdinal,
          toolIndex,
          toolOrdinal: toolIndex + 1,
          serverToolCount,
          rowIndex,
          rowPosition,
          rowRef: `row-${rowPosition}`,
          server: cleanText(row.server),
          tool: cleanText(row.tool),
          address: row.address === null ? null : cleanText(row.address),
          fingerprint: cleanText(row.fingerprint),
          totalItems: sourceSummary.totalItems,
          totalRows: sourceSummary.totalRows,
          approval: "none",
        }),
      );
      rowIndex += 1;
    }
  }

  return Object.freeze({
    previewId,
    totalItems: sourceSummary.totalItems,
    totalRows: sourceSummary.totalRows,
    entries: Object.freeze(entries),
    approval: "none",
  });
}

/** Find one entry in a location index matching all explicit target coordinates. */
export function findImportLocationEntry(
  index: ImportLocationIndex,
  target: ImportLocationTarget,
): ImportLocationEntry | null {
  for (const entry of index.entries) {
    if (entry.kind !== target.kind) continue;
    if (entry.itemIndex !== target.itemIndex) continue;
    if (entry.rowIndex !== target.rowIndex) continue;
    if (target.kind === "tool") {
      if (entry.kind === "tool" && entry.toolIndex === target.toolIndex) {
        return entry;
      }
      continue;
    }
    return entry;
  }
  return null;
}

/** Render a read-only navigation table allowing inspection of each manifest item or tool. */
export function importLocationIndexSection(
  result: ImportResult,
  options?: ImportLocationNavigationOptions,
): ViewElement | null {
  const index = buildImportLocationIndex(result, options);
  if (index === null || result.status !== "preview") return null;

  const children: ViewNode[] = [
    el("h3", {}, "Manifest positions and source locations"),
    el(
      "p",
      {},
      "Inspect any skill or individual server tool by its original manifest position. This view is read-only and never selects, saves, downloads, approves, or contacts any source.",
    ),
  ];

  if (index.entries.length === 0) {
    children.push(el("p", {}, "No manifest entries listed in this belt."));
  } else {
    children.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Manifest item"),
            el("th", {}, "Nested tool"),
            el("th", {}, "Flattened row"),
            el("th", {}, "Entry"),
            el("th", {}, "Action"),
          ),
        ),
        el(
          "tbody",
          {},
          ...index.entries.map((entry) => {
            const itemLabel = `Item ${entry.itemOrdinal} of ${entry.totalItems} (items[${entry.itemIndex}])`;
            const nestedLabel =
              entry.kind === "tool"
                ? `Tool ${entry.toolOrdinal} of ${entry.serverToolCount} (tools[${entry.toolIndex}])`
                : "Not applicable";
            const rowLabel = `Row ${entry.rowPosition} of ${entry.totalRows} (${entry.rowRef})`;
            const entryLabel =
              entry.kind === "skill"
                ? `skill: ${entry.name} (${entry.path})`
                : `tool: ${entry.server}/${entry.tool}`;
            return el(
              "tr",
              {},
              el("td", {}, itemLabel),
              el("td", {}, nestedLabel),
              el("td", {}, rowLabel),
              el("td", {}, entryLabel),
              el(
                "td",
                {},
                actionForm(
                  IMPORT_LOCATION_OPEN_ACTION,
                  hiddenTargetFields(index.previewId, entry),
                  el("button", { type: "submit" }, "Inspect location"),
                ),
              ),
            );
          }),
        ),
      ),
    );
  }

  const repeatedTools = importToolLocationsSection(result.rows);
  if (repeatedTools !== null) {
    children.push(repeatedTools);
  }

  return el("section", {}, ...children);
}

function renderFoundOnList(entry: ImportSkillLocationEntry): ViewNode[] {
  if (!entry.hasFoundOn) {
    return [entry.foundOnLabel];
  }
  return entry.foundOn.flatMap((site, index) =>
    index === 0 ? [el("code", {}, site)] : [", ", el("code", {}, site)],
  );
}

/** Render a read-only detail view for one skill or one individual server tool. */
export function importLocationDetailView(
  result: ImportResult,
  entry: ImportLocationEntry,
  options?: ImportLocationNavigationOptions,
): PickerView {
  const previewId = resolvePreviewId(entry.previewId, options);
  const body: ViewNode[] = [
    ...noticeNodes(options?.notice),
    el(
      "h2",
      {},
      entry.kind === "skill"
        ? `Skill location: ${entry.name}`
        : `Tool location: ${entry.server}/${entry.tool}`,
    ),
    el(
      "p",
      {},
      "Read-only location view. Nothing has been selected, downloaded, saved, approved, or contacted.",
    ),
    el(
      "section",
      {},
      el("h3", {}, "Manifest position"),
      el(
        "dl",
        {},
        el("dt", {}, "Manifest item ordinal"),
        el(
          "dd",
          {},
          `Item ${entry.itemOrdinal} of ${entry.totalItems} (items[${entry.itemIndex}])`,
        ),
        el("dt", {}, "Nested tool position"),
        el(
          "dd",
          {},
          entry.kind === "tool"
            ? `Tool ${entry.toolOrdinal} of ${entry.serverToolCount} (items[${entry.itemIndex}].tools[${entry.toolIndex}])`
            : "None (skill item)",
        ),
        el("dt", {}, "Flattened preview row"),
        el(
          "dd",
          {},
          `Row ${entry.rowPosition} of ${entry.totalRows} (${entry.rowRef}, rows[${entry.rowIndex}])`,
        ),
      ),
    ),
  ];

  if (entry.kind === "skill") {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Skill source details"),
        el(
          "dl",
          {},
          el("dt", {}, "Skill"),
          el("dd", {}, entry.name),
          el("dt", {}, "Provider (repository owner)"),
          el("dd", {}, entry.provider),
          el("dt", {}, "Repository"),
          el("dd", {}, el("code", {}, entry.repo)),
          el("dt", {}, "Folder"),
          el("dd", {}, el("code", {}, entry.path)),
          el("dt", {}, "Commit"),
          el("dd", {}, el("code", {}, entry.commit)),
          el("dt", {}, "Discovery sites (found_on)"),
          el("dd", {}, ...renderFoundOnList(entry)),
        ),
      ),
    );
    const sourceLocations = importSourceLocationsSection(result);
    if (sourceLocations !== null) {
      body.push(sourceLocations);
    }
  } else {
    body.push(
      el(
        "section",
        {},
        el("h3", {}, "Tool location details"),
        el(
          "dl",
          {},
          el("dt", {}, "Server"),
          el("dd", {}, entry.server),
          el("dt", {}, "Tool"),
          el("dd", {}, entry.tool),
          el("dt", {}, "Address"),
          el("dd", {}, displayAddress(entry.address)),
          el("dt", {}, "Fingerprint"),
          el("dd", {}, el("code", {}, entry.fingerprint)),
        ),
      ),
    );
    if (result.status === "preview") {
      const repeatedTools = importToolLocationsSection(result.rows);
      if (repeatedTools !== null) {
        body.push(repeatedTools);
      }
    }
  }

  body.push(
    actionForm(
      IMPORT_LOCATION_RETURN_ACTION,
      { previewId },
      el("button", { type: "submit" }, "Return to preview"),
    ),
  );

  const announcement =
    entry.kind === "skill"
      ? `Inspecting skill ${entry.name} at item ${entry.itemOrdinal} of ${entry.totalItems}, row ${entry.rowPosition} of ${entry.totalRows}.`
      : `Inspecting tool ${entry.server}/${entry.tool} at item ${entry.itemOrdinal} of ${entry.totalItems}, tool ${entry.toolOrdinal} of ${entry.serverToolCount}, row ${entry.rowPosition} of ${entry.totalRows}.`;

  return {
    title: "Import location",
    body,
    announcement,
  };
}

/** Validate a request to inspect one item's manifest location against the active preview. */
export function readImportLocationOpenAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportLocationNavigationOptions,
): ImportLocationOpenResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return {
      status: "refused",
      reason: "invalid-action",
      message: "The submitted location action is not valid.",
    };
  }

  if (nonblankSingleValue(values, "action") !== IMPORT_LOCATION_OPEN_ACTION) {
    return {
      status: "refused",
      reason: "invalid-action",
      message: "The submitted location action is not valid.",
    };
  }

  if (result.status !== "preview") {
    return {
      status: "refused",
      reason: "not-previewable",
      message: "Only a valid import preview supports location inspection.",
    };
  }

  const index = buildImportLocationIndex(result, options);
  if (index === null) {
    return {
      status: "refused",
      reason: "not-previewable",
      message: "Only a valid import preview supports location inspection.",
    };
  }

  const submittedPreviewId = nonblankSingleValue(values, "previewId");
  if (submittedPreviewId === null || submittedPreviewId !== index.previewId) {
    return {
      status: "refused",
      reason: "invalid-preview-binding",
      message:
        "This location action does not match the current preview. Review the active preview again.",
    };
  }

  const kind = nonblankSingleValue(values, "kind");
  if (kind !== "skill" && kind !== "tool") {
    return {
      status: "refused",
      reason: "invalid-target",
      message: "The requested location kind is not valid.",
    };
  }

  const itemIndex = nonNegativeIntValue(values, "itemIndex");
  const rowIndex = nonNegativeIntValue(values, "rowIndex");
  if (itemIndex === null || rowIndex === null) {
    return {
      status: "refused",
      reason: "invalid-target",
      message: "The requested manifest position is not valid.",
    };
  }

  let target: ImportLocationTarget;
  if (kind === "skill") {
    if (Object.hasOwn(values, "toolIndex")) {
      return {
        status: "refused",
        reason: "invalid-target",
        message: "A skill location cannot specify a nested tool index.",
      };
    }
    target = { kind: "skill", itemIndex, rowIndex };
  } else {
    const toolIndex = nonNegativeIntValue(values, "toolIndex");
    if (toolIndex === null) {
      return {
        status: "refused",
        reason: "invalid-target",
        message: "The requested nested tool position is not valid.",
      };
    }
    target = { kind: "tool", itemIndex, toolIndex, rowIndex };
  }

  const entry = findImportLocationEntry(index, target);
  if (entry === null) {
    return {
      status: "refused",
      reason: "unknown-target",
      message:
        "The requested manifest position does not exist in the current preview.",
    };
  }

  return {
    status: "opened",
    previewId: index.previewId,
    entry,
    target: targetFromEntry(entry),
  };
}

/** Validate a request to leave the read-only location view and restore the current preview. */
export function readImportLocationReturnAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportLocationNavigationOptions,
): ImportLocationReturnResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return {
      status: "refused",
      reason: "invalid-action",
      message: "The submitted return action is not valid.",
    };
  }

  if (nonblankSingleValue(values, "action") !== IMPORT_LOCATION_RETURN_ACTION) {
    return {
      status: "refused",
      reason: "invalid-action",
      message: "The submitted return action is not valid.",
    };
  }

  if (result.status !== "preview") {
    return {
      status: "refused",
      reason: "not-previewable",
      message: "There is no active import preview to return to.",
    };
  }

  const index = buildImportLocationIndex(result, options);
  if (index === null) {
    return {
      status: "refused",
      reason: "not-previewable",
      message: "There is no active import preview to return to.",
    };
  }

  const submittedPreviewId = nonblankSingleValue(values, "previewId");
  if (submittedPreviewId === null || submittedPreviewId !== index.previewId) {
    return {
      status: "refused",
      reason: "invalid-preview-binding",
      message:
        "This return action does not match the current preview. Review the active preview again.",
    };
  }

  return {
    status: "returned",
    previewId: index.previewId,
  };
}
