import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;
const defaultPreviewLimit = 400;
const maxLcsCells = 250_000;
const omissionMarker = "...";
const displayEscapePattern = /^\\u[0-9a-f]{4}/;

const unsafeLabelPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

// Preserve \t, \n and \r so multiline and whitespace-only diffs remain readable.
const unsafeBodyPattern =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;

export type DescriptionEvidenceSnapshot = {
  readonly server: string;
  readonly definition: ToolDefinition;
};

export type DescriptionComparisonRequest = {
  readonly notice: UpdateNotice;
  readonly decision?: ApprovalDecision;
  readonly before?: DescriptionEvidenceSnapshot | null;
  readonly after?: DescriptionEvidenceSnapshot | null;
  /** Must be explicitly true to open the separate detail view. */
  readonly open: boolean;
  /** When true, preserve complete description text without preview truncation. */
  readonly fullText?: boolean;
  /** Character limit applied per description when fullText is false. */
  readonly previewLimit?: number;
};

export type DescriptionComparisonStatus =
  | "closed"
  | "not-soft-warning"
  | "invalid-notice"
  | "missing-historical-evidence"
  | "missing-current-evidence"
  | "evidence-mismatch"
  | "unchanged"
  | "added"
  | "removed"
  | "changed"
  | "whitespace-only";

export type DescriptionDiffLine = {
  readonly kind: "context" | "removed" | "added";
  readonly text: string;
};

export type DescriptionComparisonResult = {
  readonly status: DescriptionComparisonStatus;
  readonly open: boolean;
  readonly fullText: boolean;
  readonly truncated: boolean;
  readonly server: string | null;
  readonly toolName: string | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string | null;
  readonly noticeText: string | null;
  readonly changedFields: readonly string[];
  readonly previousDescription: string | null;
  readonly currentDescription: string | null;
  readonly lines: readonly DescriptionDiffLine[];
  readonly summary: string;
  readonly plainText: string;
  readonly view: ViewElement | null;
};

function safeLabel(value: string): string {
  return value.replace(unsafeLabelPattern, " ");
}

function safeBody(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(unsafeBodyPattern, (character) => {
      const codePoint = character.codePointAt(0)!;
      return `\\u${codePoint.toString(16).padStart(4, "0")}`;
    });
}

function normalizedChangedFields(fields: unknown): readonly string[] {
  if (!Array.isArray(fields)) return Object.freeze([]);
  const cleaned: string[] = [];
  for (const field of fields) {
    if (typeof field !== "string") continue;
    const text = safeLabel(field).trim();
    if (text.length > 0) cleaned.push(text);
  }
  return Object.freeze(cleaned);
}

function validToolNotice(notice: unknown): notice is UpdateNotice {
  if (notice === null || typeof notice !== "object") return false;
  const value = notice as Partial<UpdateNotice>;
  return (
    value.kind === "tool" &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    typeof value.server === "string" &&
    value.server.trim().length > 0 &&
    typeof value.previousVersion === "string" &&
    fingerprintPattern.test(value.previousVersion) &&
    typeof value.currentVersion === "string" &&
    fingerprintPattern.test(value.currentVersion) &&
    value.previousVersion !== value.currentVersion &&
    Array.isArray(value.changedFields)
  );
}

function isSoftWarningDecision(decision: unknown): boolean {
  if (decision === null || typeof decision !== "object") return false;
  const value = decision as Partial<ApprovalDecision>;
  return value.outcome === "soft-warning";
}

function extractDescription(definition: ToolDefinition):
  | { readonly present: false }
  | {
      readonly present: true;
      readonly text: string;
      readonly canonical: string;
    } {
  if (!Object.hasOwn(definition, "description")) return { present: false };
  const raw = definition.description;
  if (raw === undefined) return { present: false };
  const canonical = canonicalDescription(raw);
  return {
    present: true,
    text: typeof raw === "string" ? raw : canonical,
    canonical,
  };
}

function canonicalDescription(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalDescription(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalDescription(record[key])}`)
    .join(",")}}`;
}

function isWhitespaceOnlyChange(previous: string, current: string): boolean {
  return (
    previous !== current &&
    previous.replace(/\s+/g, " ").trim() === current.replace(/\s+/g, " ").trim()
  );
}

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

function nextTokenEnd(text: string, index: number): number {
  if (index >= text.length) return text.length;
  if (text[index] === "\\") {
    if (text[index + 1] === "\\") return index + 2;
    if (displayEscapePattern.test(text.slice(index, index + 6))) {
      return index + 6;
    }
  }
  const codePoint = text.codePointAt(index)!;
  return index + (codePoint > 0xffff ? 2 : 1);
}

function tokenBoundaryAtOrBefore(text: string, target: number): number {
  const clamped = Math.max(0, Math.min(target, text.length));
  let index = 0;
  while (index < text.length) {
    const end = nextTokenEnd(text, index);
    if (end > clamped) return index;
    index = end;
  }
  return text.length;
}

function findFirstDifferenceOffset(previous: string, current: string): number {
  let index = 0;
  while (index < previous.length && index < current.length) {
    const prevEnd = nextTokenEnd(previous, index);
    const currEnd = nextTokenEnd(current, index);
    if (
      prevEnd !== currEnd ||
      previous.slice(index, prevEnd) !== current.slice(index, currEnd)
    ) {
      return index;
    }
    index = prevEnd;
  }
  return index;
}

function previewText(
  text: string,
  fullText: boolean,
  limit: number,
): { readonly text: string; readonly truncated: boolean } {
  if (fullText || text.length <= limit) {
    return { text, truncated: false };
  }
  let end = tokenBoundaryAtOrBefore(text, limit);
  if (end === 0) {
    end = nextTokenEnd(text, 0);
  }
  return { text: text.slice(0, end), truncated: end < text.length };
}

type ComparisonPreview = {
  readonly previousText: string;
  readonly currentText: string;
  readonly truncated: boolean;
  readonly windowed: boolean;
  readonly omittedBefore: boolean;
  readonly omittedAfter: boolean;
};

function buildComparisonPreview(
  previous: string,
  current: string,
  fullText: boolean,
  limit: number,
): ComparisonPreview {
  if (fullText || (previous.length <= limit && current.length <= limit)) {
    return {
      previousText: previous,
      currentText: current,
      truncated: false,
      windowed: false,
      omittedBefore: false,
      omittedAfter: false,
    };
  }

  const prevStartPreview = previewText(previous, false, limit);
  const currStartPreview = previewText(current, false, limit);
  if (prevStartPreview.text !== currStartPreview.text) {
    const truncated = prevStartPreview.truncated || currStartPreview.truncated;
    return {
      previousText: prevStartPreview.text,
      currentText: currStartPreview.text,
      truncated,
      windowed: false,
      omittedBefore: false,
      omittedAfter: truncated,
    };
  }

  const diffIndex = findFirstDifferenceOffset(previous, current);
  const leadingContext = Math.floor(limit / 3);
  const windowStart = tokenBoundaryAtOrBefore(
    previous,
    Math.max(0, diffIndex - leadingContext),
  );
  const rawEnd = windowStart + limit;

  let prevEnd = tokenBoundaryAtOrBefore(previous, rawEnd);
  if (prevEnd <= diffIndex && diffIndex < previous.length) {
    prevEnd = nextTokenEnd(previous, diffIndex);
  }
  let currEnd = tokenBoundaryAtOrBefore(current, rawEnd);
  if (currEnd <= diffIndex && diffIndex < current.length) {
    currEnd = nextTokenEnd(current, diffIndex);
  }

  const omittedBefore = windowStart > 0;
  const prevOmittedAfter = prevEnd < previous.length;
  const currOmittedAfter = currEnd < current.length;
  const prefix = omittedBefore ? omissionMarker : "";

  return {
    previousText: `${prefix}${previous.slice(windowStart, prevEnd)}${prevOmittedAfter ? omissionMarker : ""}`,
    currentText: `${prefix}${current.slice(windowStart, currEnd)}${currOmittedAfter ? omissionMarker : ""}`,
    truncated: omittedBefore || prevOmittedAfter || currOmittedAfter,
    windowed: true,
    omittedBefore,
    omittedAfter: prevOmittedAfter || currOmittedAfter,
  };
}

function truncationNotice(
  preview: ComparisonPreview,
  total: number,
  unitLabel: string,
): string {
  if (!preview.windowed) {
    return `[Preview truncated; request full text to view all ${total} ${unitLabel}.]`;
  }
  const omittedParts: string[] = [];
  if (preview.omittedBefore) omittedParts.push("before");
  if (preview.omittedAfter) omittedParts.push("after");
  const omissionDetail =
    omittedParts.length > 0
      ? `; text omitted ${omittedParts.join(" and ")} excerpt`
      : "";
  return `[Preview truncated around the first difference${omissionDetail}. Request full text to view all ${total} ${unitLabel}.]`;
}

/**
 * Compute a readable line-by-line plain text diff for two description strings.
 * Normalizes CRLF to LF for line matching without mutating caller inputs.
 */
export function formatToolDescriptionDiff(
  previous: string,
  current: string,
): readonly DescriptionDiffLine[] {
  const oldLines = splitLines(previous);
  const newLines = splitLines(current);
  const m = oldLines.length;
  const n = newLines.length;

  if (m * n > maxLcsCells) {
    const fallback: DescriptionDiffLine[] = [
      ...oldLines.map((text) =>
        Object.freeze({ kind: "removed" as const, text }),
      ),
      ...newLines.map((text) =>
        Object.freeze({ kind: "added" as const, text }),
      ),
    ];
    return Object.freeze(fallback);
  }

  const dp: Uint32Array[] = Array.from(
    { length: m + 1 },
    () => new Uint32Array(n + 1),
  );
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] =
        oldLines[i] === newLines[j]
          ? dp[i + 1]![j + 1]! + 1
          : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const result: DescriptionDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push(Object.freeze({ kind: "context", text: oldLines[i]! }));
      i += 1;
      j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push(Object.freeze({ kind: "removed", text: oldLines[i]! }));
      i += 1;
    } else {
      result.push(Object.freeze({ kind: "added", text: newLines[j]! }));
      j += 1;
    }
  }
  while (i < m) {
    result.push(Object.freeze({ kind: "removed", text: oldLines[i]! }));
    i += 1;
  }
  while (j < n) {
    result.push(Object.freeze({ kind: "added", text: newLines[j]! }));
    j += 1;
  }
  return Object.freeze(result);
}

function buildHeaderLines(
  server: string,
  toolName: string,
  previousVersion: string,
  currentVersion: string,
  changedFields: readonly string[],
  summary: string,
): string[] {
  const header = [
    `Tool description detail: ${toolName} on server ${server}`,
    `Previous version: ${previousVersion}`,
    `Current version: ${currentVersion}`,
  ];
  if (changedFields.length > 0) {
    header.push(`Changed fields: ${changedFields.join(", ")}`);
  }
  header.push(`Status: ${summary}`);
  return header;
}

function buildView(
  server: string,
  toolName: string,
  previousVersion: string,
  currentVersion: string,
  changedFields: readonly string[],
  summary: string,
  diffText: string | null,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, `Description detail: ${toolName} on server ${server}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, previousVersion),
      "; current version: ",
      el("code", {}, currentVersion),
      ".",
    ),
  ];
  if (changedFields.length > 0) {
    children.push(el("p", {}, `Changed fields: ${changedFields.join(", ")}.`));
  }
  children.push(el("p", {}, summary));
  if (diffText !== null && diffText.length > 0) {
    children.push(el("pre", {}, diffText));
  }
  return el("section", { "data-detail-view": "tool-description" }, ...children);
}

function emptyResult(
  status: DescriptionComparisonStatus,
  open: boolean,
  fullText: boolean,
  notice: UpdateNotice | null,
  summary: string,
): DescriptionComparisonResult {
  const server =
    notice !== null && typeof notice.server === "string"
      ? safeLabel(notice.server)
      : null;
  const toolName =
    notice !== null && typeof notice.name === "string"
      ? safeLabel(notice.name)
      : null;
  const previousVersion =
    notice !== null && typeof notice.previousVersion === "string"
      ? safeLabel(notice.previousVersion)
      : null;
  const currentVersion =
    notice !== null && typeof notice.currentVersion === "string"
      ? safeLabel(notice.currentVersion)
      : null;
  const noticeText =
    notice !== null && typeof notice.text === "string"
      ? safeLabel(notice.text)
      : null;
  const changedFields =
    notice !== null
      ? normalizedChangedFields(notice.changedFields)
      : Object.freeze([]);

  const showDetailView =
    open &&
    status !== "closed" &&
    status !== "not-soft-warning" &&
    status !== "invalid-notice" &&
    server !== null &&
    toolName !== null &&
    previousVersion !== null &&
    currentVersion !== null;

  const plainText = showDetailView
    ? buildHeaderLines(
        server,
        toolName,
        previousVersion,
        currentVersion,
        changedFields,
        summary,
      ).join("\n")
    : "";

  const view = showDetailView
    ? buildView(
        server,
        toolName,
        previousVersion,
        currentVersion,
        changedFields,
        summary,
        null,
      )
    : null;

  return Object.freeze({
    status,
    open,
    fullText,
    truncated: false,
    server,
    toolName,
    previousVersion,
    currentVersion,
    noticeText,
    changedFields,
    previousDescription: null,
    currentDescription: null,
    lines: Object.freeze([]),
    summary,
    plainText,
    view,
  });
}

function prefixDiffLines(lines: readonly DescriptionDiffLine[]): string[] {
  return lines.map((line) => {
    const prefix =
      line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  ";
    return `${prefix}${line.text}`;
  });
}

/**
 * Build a separate, explicitly opened plain-text detail view comparing the
 * old and new descriptions of a tool bound to an existing soft-warning notice.
 * Never retrieves definitions, invents comparison links, makes approval
 * decisions, or contacts servers.
 */
export async function compareToolDescriptionDetail(
  request: DescriptionComparisonRequest,
): Promise<DescriptionComparisonResult> {
  const open = request.open === true;
  const fullText = request.fullText === true;
  const limit =
    typeof request.previewLimit === "number" &&
    Number.isFinite(request.previewLimit) &&
    request.previewLimit > 0
      ? Math.floor(request.previewLimit)
      : defaultPreviewLimit;

  if (!validToolNotice(request.notice)) {
    return emptyResult(
      "invalid-notice",
      open,
      fullText,
      null,
      "The update notice is not a valid tool notice with distinct fingerprints.",
    );
  }

  const notice = request.notice;

  if (
    request.decision !== undefined &&
    !isSoftWarningDecision(request.decision)
  ) {
    return emptyResult(
      "not-soft-warning",
      open,
      fullText,
      notice,
      "Description comparison requires an existing soft-warning decision.",
    );
  }

  if (!open) {
    return emptyResult(
      "closed",
      false,
      fullText,
      notice,
      "Description detail view is closed.",
    );
  }

  const before = request.before ?? null;
  const after = request.after ?? null;

  if (before === null) {
    return emptyResult(
      "missing-historical-evidence",
      true,
      fullText,
      notice,
      "Historical definition evidence is missing; cannot determine whether the description changed or was removed.",
    );
  }

  if (after === null) {
    return emptyResult(
      "missing-current-evidence",
      true,
      fullText,
      notice,
      "Current definition evidence is missing; cannot compare tool descriptions.",
    );
  }

  if (
    before.server !== notice.server ||
    after.server !== notice.server ||
    before.definition?.name !== notice.name ||
    after.definition?.name !== notice.name
  ) {
    return emptyResult(
      "evidence-mismatch",
      true,
      fullText,
      notice,
      "Supplied evidence does not match the notice server and tool name.",
    );
  }

  let beforeFingerprint: string;
  let afterFingerprint: string;
  try {
    beforeFingerprint = await toolFingerprint(before.definition);
    afterFingerprint = await toolFingerprint(after.definition);
  } catch {
    return emptyResult(
      "evidence-mismatch",
      true,
      fullText,
      notice,
      "Supplied tool definition evidence could not be fingerprinted.",
    );
  }

  if (
    beforeFingerprint === notice.currentVersion &&
    afterFingerprint === notice.previousVersion
  ) {
    return emptyResult(
      "evidence-mismatch",
      true,
      fullText,
      notice,
      "Supplied before and after snapshots appear swapped relative to the notice fingerprints.",
    );
  }

  if (
    beforeFingerprint !== notice.previousVersion ||
    afterFingerprint !== notice.currentVersion
  ) {
    return emptyResult(
      "evidence-mismatch",
      true,
      fullText,
      notice,
      "Supplied tool definition fingerprints do not match the notice versions.",
    );
  }

  const server = safeLabel(notice.server!);
  const toolName = safeLabel(notice.name);
  const previousVersion = safeLabel(notice.previousVersion);
  const currentVersion = safeLabel(notice.currentVersion);
  const noticeText =
    typeof notice.text === "string" ? safeLabel(notice.text) : null;
  const changedFields = normalizedChangedFields(notice.changedFields);

  const prevDesc = extractDescription(before.definition);
  const currDesc = extractDescription(after.definition);

  let status: DescriptionComparisonStatus;
  let summary: string;
  let lines: readonly DescriptionDiffLine[] = Object.freeze([]);
  let truncated = false;
  let previousDescription: string | null = prevDesc.present
    ? safeBody(prevDesc.text)
    : null;
  let currentDescription: string | null = currDesc.present
    ? safeBody(currDesc.text)
    : null;
  let diffBodyLines: string[] = [];

  if (!prevDesc.present && !currDesc.present) {
    status = "unchanged";
    summary =
      changedFields.length > 0
        ? `Description is unchanged (absent in both definitions). Changed fields: ${changedFields.join(", ")}.`
        : "Description is unchanged (absent in both definitions).";
  } else if (prevDesc.present && !currDesc.present) {
    status = "removed";
    summary = "Description was removed in the current definition.";
    const prevPreview = previewText(safeBody(prevDesc.text), fullText, limit);
    truncated = prevPreview.truncated;
    lines = Object.freeze(
      splitLines(prevPreview.text).map((text) =>
        Object.freeze({ kind: "removed" as const, text }),
      ),
    );
    diffBodyLines = [
      ...prefixDiffLines(lines),
      "(description removed in current definition)",
    ];
    if (truncated) {
      diffBodyLines.push(
        `[Preview truncated; request full text to view all ${safeBody(prevDesc.text).length} display characters.]`,
      );
    }
  } else if (!prevDesc.present && currDesc.present) {
    status = "added";
    summary = "Description was added in the current definition.";
    const currPreview = previewText(safeBody(currDesc.text), fullText, limit);
    truncated = currPreview.truncated;
    lines = Object.freeze(
      splitLines(currPreview.text).map((text) =>
        Object.freeze({ kind: "added" as const, text }),
      ),
    );
    diffBodyLines = [
      "(no description in previous definition)",
      ...prefixDiffLines(lines),
    ];
    if (truncated) {
      diffBodyLines.push(
        `[Preview truncated; request full text to view all ${safeBody(currDesc.text).length} display characters.]`,
      );
    }
  } else if (prevDesc.present && currDesc.present) {
    if (prevDesc.canonical === currDesc.canonical) {
      status = "unchanged";
      summary =
        changedFields.length > 0
          ? `Description is unchanged. Changed fields: ${changedFields.join(", ")}.`
          : "Description is unchanged.";
    } else if (isWhitespaceOnlyChange(prevDesc.text, currDesc.text)) {
      status = "whitespace-only";
      summary = "Whitespace-only change detected in tool description.";
      const prevDisplay = safeBody(prevDesc.text);
      const currDisplay = safeBody(currDesc.text);
      const preview = buildComparisonPreview(
        prevDisplay,
        currDisplay,
        fullText,
        limit,
      );
      truncated = preview.truncated;
      lines = formatToolDescriptionDiff(
        preview.previousText,
        preview.currentText,
      );
      diffBodyLines = [
        "Whitespace-only change detected.",
        `Previous (escaped): ${JSON.stringify(preview.previousText)}`,
        `Current (escaped): ${JSON.stringify(preview.currentText)}`,
        ...prefixDiffLines(lines),
      ];
      if (truncated) {
        const total = Math.max(prevDisplay.length, currDisplay.length);
        diffBodyLines.push(
          truncationNotice(preview, total, "display characters"),
        );
      }
    } else {
      status = "changed";
      summary = "Tool description changed.";
      const prevDisplay = safeBody(prevDesc.text);
      const currDisplay = safeBody(currDesc.text);
      const preview = buildComparisonPreview(
        prevDisplay,
        currDisplay,
        fullText,
        limit,
      );
      truncated = preview.truncated;
      lines = formatToolDescriptionDiff(
        preview.previousText,
        preview.currentText,
      );
      diffBodyLines = prefixDiffLines(lines);
      if (truncated) {
        const total = Math.max(prevDisplay.length, currDisplay.length);
        diffBodyLines.push(
          truncationNotice(preview, total, "display characters"),
        );
      }
    }
  } else {
    status = "unchanged";
    summary = "Description is unchanged.";
  }

  const headerLines = buildHeaderLines(
    server,
    toolName,
    previousVersion,
    currentVersion,
    changedFields,
    summary,
  );
  const diffBlock = diffBodyLines.length > 0 ? diffBodyLines.join("\n") : null;
  const plainText =
    diffBlock !== null
      ? `${headerLines.join("\n")}\n\n${diffBlock}`
      : headerLines.join("\n");

  return Object.freeze({
    status,
    open: true,
    fullText,
    truncated,
    server,
    toolName,
    previousVersion,
    currentVersion,
    noticeText,
    changedFields,
    previousDescription,
    currentDescription,
    lines,
    summary,
    plainText,
    view: buildView(
      server,
      toolName,
      previousVersion,
      currentVersion,
      changedFields,
      summary,
      diffBlock,
    ),
  });
}
