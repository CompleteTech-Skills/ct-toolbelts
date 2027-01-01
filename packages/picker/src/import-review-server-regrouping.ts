/** Read-only, hint-only detection of familiar tool names redistributed across servers. */

import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  type ImportPreviewResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ServerRegroupingEntry = {
  readonly label: string;
  readonly result: ImportResult;
};

export type ServerRegroupingToolRow = Extract<ImportRow, { kind: "tool" }>;

export type ExactToolMatch = {
  readonly server: string;
  readonly tool: string;
  readonly previous: ServerRegroupingToolRow;
  readonly current: ServerRegroupingToolRow;
  readonly addressChanged: boolean;
  readonly fingerprintChanged: boolean;
};

export type UniqueServerMove = {
  readonly hint: "unique-tool-name-across-servers";
  readonly tool: string;
  readonly previous: ServerRegroupingToolRow;
  readonly current: ServerRegroupingToolRow;
  readonly addressChanged: boolean;
  readonly fingerprintChanged: boolean;
};

export type AmbiguousServerMoveGroup = {
  readonly hint: "repeated-tool-name-across-servers";
  readonly tool: string;
  readonly previous: readonly ServerRegroupingToolRow[];
  readonly current: readonly ServerRegroupingToolRow[];
};

export type ImportReviewServerRegrouping =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly previousLabel: string;
      readonly currentLabel: string;
      readonly previousBeltName: string;
      readonly currentBeltName: string;
      readonly exactMatches: readonly ExactToolMatch[];
      readonly reordered: boolean;
      readonly uniqueMoves: readonly UniqueServerMove[];
      readonly ambiguousMoves: readonly AmbiguousServerMoveGroup[];
      readonly removed: readonly ServerRegroupingToolRow[];
      readonly added: readonly ServerRegroupingToolRow[];
    }
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly requiresFullReview: true;
      readonly previousLabel: string;
      readonly currentLabel: string;
      readonly message: string;
      readonly exactMatches: readonly [];
      readonly reordered: false;
      readonly uniqueMoves: readonly [];
      readonly ambiguousMoves: readonly [];
      readonly removed: readonly [];
      readonly added: readonly [];
    };

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function displayLabel(label: string, fallback: string): string {
  const cleaned = cleanText(label.trim());
  return cleaned.length > 0 ? cleaned : fallback;
}

function normalizeAddress(address: string | null): string | null {
  if (address === null || address.trim().length === 0) return null;
  return address;
}

function addressText(address: string | null): string {
  const normalized = normalizeAddress(address);
  return normalized === null ? "Address not provided" : cleanText(normalized);
}

function toolRows(preview: ImportPreviewResult): ServerRegroupingToolRow[] {
  return preview.rows.filter(
    (row): row is ServerRegroupingToolRow => row.kind === "tool",
  );
}

function serverToolKey(row: ServerRegroupingToolRow): string {
  return JSON.stringify([row.server, row.tool]);
}

function fullSignature(row: ServerRegroupingToolRow): string {
  return JSON.stringify([
    row.server,
    row.tool,
    normalizeAddress(row.address),
    row.fingerprint,
  ]);
}

function rowIdentity(row: ImportRow): string {
  return row.kind === "tool"
    ? JSON.stringify(["tool", row.server, row.tool])
    : JSON.stringify(["skill", row.repo, row.path]);
}

function hasAddressChanged(
  previous: ServerRegroupingToolRow,
  current: ServerRegroupingToolRow,
): boolean {
  const prevAddress = normalizeAddress(previous.address);
  const currAddress = normalizeAddress(current.address);
  if (prevAddress === null && currAddress === null) return false;
  return prevAddress !== currAddress;
}

function comparisonUnavailable(
  previous: ServerRegroupingEntry,
  current: ServerRegroupingEntry,
  message: string,
): ImportReviewServerRegrouping {
  return {
    status: "unavailable",
    readOnly: true,
    requiresFullReview: true,
    previousLabel: displayLabel(previous.label, "Previous file"),
    currentLabel: displayLabel(current.label, "Replacement file"),
    message,
    exactMatches: [],
    reordered: false,
    uniqueMoves: [],
    ambiguousMoves: [],
    removed: [],
    added: [],
  };
}

/**
 * Compare tool rows in two import previews to surface familiar tool names
 * redistributed across servers. Exact (server, tool) matches are paired first;
 * remaining rows are grouped by tool name into unique possible moves, ambiguous
 * repetitions, ordinary removals, and ordinary additions.
 *
 * Matching names are informational hints only and never imply two definitions
 * are interchangeable or transfer any prior approval.
 */
export function compareImportReviewServerRegrouping(
  previous: ServerRegroupingEntry,
  current: ServerRegroupingEntry,
): ImportReviewServerRegrouping {
  if (
    previous.result.status !== "preview" &&
    current.result.status !== "preview"
  ) {
    return comparisonUnavailable(
      previous,
      current,
      "Neither file has a valid preview. Open and review both files again.",
    );
  }
  if (previous.result.status !== "preview") {
    return comparisonUnavailable(
      previous,
      current,
      "The previous file has no valid preview. Open and review both files again.",
    );
  }
  if (current.result.status !== "preview") {
    return comparisonUnavailable(
      previous,
      current,
      "The replacement file has no valid preview. Open and review the replacement file again.",
    );
  }

  const previousRows = toolRows(previous.result);
  const currentRows = toolRows(current.result);

  const prevMatched = new Set<number>();
  const currMatched = new Set<number>();
  const exactPairs: Array<{
    readonly previousIndex: number;
    readonly currentIndex: number;
    readonly match: ExactToolMatch;
  }> = [];

  // Phase 1a: pair identical (server, tool, address, fingerprint) entries first
  // so reordered duplicate entries do not produce false fingerprint changes.
  const currBySignature = new Map<string, number[]>();
  currentRows.forEach((row, index) => {
    const key = fullSignature(row);
    const list = currBySignature.get(key) ?? [];
    list.push(index);
    currBySignature.set(key, list);
  });

  previousRows.forEach((prevRow, prevIndex) => {
    const key = fullSignature(prevRow);
    const list = currBySignature.get(key);
    if (!list || list.length === 0) return;
    const currIndex = list.shift()!;
    const currRow = currentRows[currIndex]!;
    prevMatched.add(prevIndex);
    currMatched.add(currIndex);
    exactPairs.push({
      previousIndex: prevIndex,
      currentIndex: currIndex,
      match: {
        server: prevRow.server,
        tool: prevRow.tool,
        previous: prevRow,
        current: currRow,
        addressChanged: false,
        fingerprintChanged: false,
      },
    });
  });

  // Phase 1b: pair any remaining exact (server, tool) entries.
  const currByServerTool = new Map<string, number[]>();
  currentRows.forEach((row, index) => {
    if (currMatched.has(index)) return;
    const key = serverToolKey(row);
    const list = currByServerTool.get(key) ?? [];
    list.push(index);
    currByServerTool.set(key, list);
  });

  previousRows.forEach((prevRow, prevIndex) => {
    if (prevMatched.has(prevIndex)) return;
    const key = serverToolKey(prevRow);
    const list = currByServerTool.get(key);
    if (!list || list.length === 0) return;
    const currIndex = list.shift()!;
    const currRow = currentRows[currIndex]!;
    prevMatched.add(prevIndex);
    currMatched.add(currIndex);
    exactPairs.push({
      previousIndex: prevIndex,
      currentIndex: currIndex,
      match: {
        server: prevRow.server,
        tool: prevRow.tool,
        previous: prevRow,
        current: currRow,
        addressChanged: hasAddressChanged(prevRow, currRow),
        fingerprintChanged: prevRow.fingerprint !== currRow.fingerprint,
      },
    });
  });

  const sortedByPrev = [...exactPairs].sort(
    (a, b) => a.previousIndex - b.previousIndex,
  );
  const exactMatches = sortedByPrev.map((entry) => entry.match);

  let reordered = false;
  for (let i = 1; i < sortedByPrev.length; i += 1) {
    if (sortedByPrev[i]!.currentIndex < sortedByPrev[i - 1]!.currentIndex) {
      reordered = true;
      break;
    }
  }
  if (!reordered) {
    // Compare only rows with surviving identities so additions and removals do
    // not look like reordering. Skills participate because they share row order.
    const currentByIdentity = new Map<string, number[]>();
    current.result.rows.forEach((row, index) => {
      const identity = rowIdentity(row);
      const indices = currentByIdentity.get(identity) ?? [];
      indices.push(index);
      currentByIdentity.set(identity, indices);
    });
    const survivingCurrentIndices: number[] = [];
    previous.result.rows.forEach((row) => {
      const indices = currentByIdentity.get(rowIdentity(row));
      const index = indices?.shift();
      if (index !== undefined) survivingCurrentIndices.push(index);
    });
    for (let index = 1; index < survivingCurrentIndices.length; index += 1) {
      if (
        survivingCurrentIndices[index]! < survivingCurrentIndices[index - 1]!
      ) {
        reordered = true;
        break;
      }
    }
  }

  // Phase 2: group remaining unmatched rows by tool name.
  const remainingPrevByTool = new Map<string, ServerRegroupingToolRow[]>();
  const remainingCurrByTool = new Map<string, ServerRegroupingToolRow[]>();

  previousRows.forEach((row, index) => {
    if (prevMatched.has(index)) return;
    const list = remainingPrevByTool.get(row.tool) ?? [];
    list.push(row);
    remainingPrevByTool.set(row.tool, list);
  });

  currentRows.forEach((row, index) => {
    if (currMatched.has(index)) return;
    const list = remainingCurrByTool.get(row.tool) ?? [];
    list.push(row);
    remainingCurrByTool.set(row.tool, list);
  });

  const uniqueMoves: UniqueServerMove[] = [];
  const ambiguousMoves: AmbiguousServerMoveGroup[] = [];
  const removed: ServerRegroupingToolRow[] = [];
  const added: ServerRegroupingToolRow[] = [];

  for (const [toolName, prevGroup] of remainingPrevByTool) {
    const currGroup = remainingCurrByTool.get(toolName);
    if (!currGroup || currGroup.length === 0) {
      removed.push(...prevGroup);
      continue;
    }
    if (prevGroup.length === 1 && currGroup.length === 1) {
      const prevRow = prevGroup[0]!;
      const currRow = currGroup[0]!;
      uniqueMoves.push({
        hint: "unique-tool-name-across-servers",
        tool: toolName,
        previous: prevRow,
        current: currRow,
        addressChanged: hasAddressChanged(prevRow, currRow),
        fingerprintChanged: prevRow.fingerprint !== currRow.fingerprint,
      });
    } else {
      ambiguousMoves.push({
        hint: "repeated-tool-name-across-servers",
        tool: toolName,
        previous: prevGroup,
        current: currGroup,
      });
    }
  }

  for (const [toolName, currGroup] of remainingCurrByTool) {
    if (!remainingPrevByTool.has(toolName)) {
      added.push(...currGroup);
    }
  }

  return {
    status: "compared",
    readOnly: true,
    requiresFullReview: true,
    previousLabel: displayLabel(previous.label, "Previous file"),
    currentLabel: displayLabel(current.label, "Replacement file"),
    previousBeltName: previous.result.belt.name,
    currentBeltName: current.result.belt.name,
    exactMatches,
    reordered,
    uniqueMoves,
    ambiguousMoves,
    removed,
    added,
  };
}

function formatRowDetails(row: ServerRegroupingToolRow): string {
  return `server=${cleanText(row.server)} | address=${addressText(row.address)} | fingerprint=${cleanText(row.fingerprint)}`;
}

/** Render a plain-text summary of redistributed tool names across servers. */
export function formatImportReviewServerRegroupingText(
  comparison: ImportReviewServerRegrouping,
): string {
  const lines: string[] = [
    "Server regrouping comparison",
    `Previous: ${comparison.previousLabel} | Replacement: ${comparison.currentLabel}`,
    "Matching tool names are hints only. Two definitions are never interchangeable, and no prior approval carries forward.",
  ];

  if (comparison.status === "unavailable") {
    lines.push("", cleanText(comparison.message));
    return lines.join("\n");
  }

  lines.push(
    `Belt: ${cleanText(comparison.previousBeltName)} -> ${cleanText(comparison.currentBeltName)}`,
  );

  if (comparison.reordered) {
    lines.push("Note: Exact-match rows were reordered.");
  }

  lines.push("");
  const changedExactMatches = comparison.exactMatches.filter(
    (match) => match.addressChanged || match.fingerprintChanged,
  );
  if (changedExactMatches.length > 0) {
    lines.push("Changed exact server and tool matches:");
    for (const match of changedExactMatches) {
      const flags: string[] = [];
      if (match.fingerprintChanged) flags.push("fingerprint changed");
      if (match.addressChanged) flags.push("address changed");
      lines.push(`  Tool: ${cleanText(match.tool)} [${flags.join(", ")}]`);
      lines.push(`    Old: ${formatRowDetails(match.previous)}`);
      lines.push(`    New: ${formatRowDetails(match.current)}`);
    }
    lines.push("");
  }
  if (
    comparison.uniqueMoves.length === 0 &&
    comparison.ambiguousMoves.length === 0
  ) {
    lines.push("No possible moves detected among remaining tool names.");
  } else {
    lines.push("Uniquely matched possible moves:");
    if (comparison.uniqueMoves.length === 0) {
      lines.push("  None.");
    } else {
      for (const move of comparison.uniqueMoves) {
        const flags: string[] = [];
        if (move.fingerprintChanged) flags.push("fingerprint changed");
        if (move.addressChanged) flags.push("address changed");
        const suffix = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
        lines.push(`  Tool: ${cleanText(move.tool)}${suffix}`);
        lines.push(`    Old: ${formatRowDetails(move.previous)}`);
        lines.push(`    New: ${formatRowDetails(move.current)}`);
      }
    }

    lines.push("");
    lines.push("Ambiguous repetitions (not paired):");
    if (comparison.ambiguousMoves.length === 0) {
      lines.push("  None.");
    } else {
      for (const group of comparison.ambiguousMoves) {
        lines.push(`  Tool: ${cleanText(group.tool)}`);
        for (const row of group.previous) {
          lines.push(`    Old: ${formatRowDetails(row)}`);
        }
        for (const row of group.current) {
          lines.push(`    New: ${formatRowDetails(row)}`);
        }
      }
    }
  }

  lines.push("");
  lines.push("Ordinary removals:");
  if (comparison.removed.length === 0) {
    lines.push("  None.");
  } else {
    for (const row of comparison.removed) {
      lines.push(`  Tool: ${cleanText(row.tool)} | ${formatRowDetails(row)}`);
    }
  }

  lines.push("");
  lines.push("Ordinary additions:");
  if (comparison.added.length === 0) {
    lines.push("  None.");
  } else {
    for (const row of comparison.added) {
      lines.push(`  Tool: ${cleanText(row.tool)} | ${formatRowDetails(row)}`);
    }
  }

  lines.push("");
  lines.push(
    `Exact server and tool matches: ${comparison.exactMatches.length}`,
  );
  lines.push(
    "Full review is still required before continuing with the replacement preview.",
  );
  return lines.join("\n");
}

/** Build a read-only PickerView section containing the plain-text comparison. */
export function importReviewServerRegroupingSection(
  comparison: ImportReviewServerRegrouping,
): ViewNode {
  return el(
    "section",
    { "aria-label": "Server regrouping comparison" },
    el("h3", {}, "Server regrouping comparison"),
    el("pre", {}, formatImportReviewServerRegroupingText(comparison)),
  );
}

/**
 * Render the current import review screen with the plain-text server regrouping
 * comparison alongside it. Continue and cancel actions remain bound strictly to
 * the current preview, and no downloads occur.
 */
export function importReviewServerRegroupingView(
  previous: ServerRegroupingEntry,
  current: ServerRegroupingEntry,
  options?: ImportReviewScreenOptions,
): PickerView {
  const comparison = compareImportReviewServerRegrouping(previous, current);
  const view = importReviewView(current.result, options);
  const section = importReviewServerRegroupingSection(comparison);

  // Keep continue and cancel forms at the end of the body, bound to current.
  const trailingCount = current.result.status === "preview" ? 2 : 1;
  const insertAt = Math.max(0, view.body.length - trailingCount);
  const body = [
    ...view.body.slice(0, insertAt),
    section,
    ...view.body.slice(insertAt),
  ];

  return {
    ...view,
    body,
  };
}
