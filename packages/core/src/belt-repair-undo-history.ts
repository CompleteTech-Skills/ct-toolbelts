import { parseDocument } from "yaml";
import {
  readBelt,
  type BeltProblem,
  type ReadBeltResult,
} from "./belt-reader.ts";
import {
  compareBeltCorrectionSession,
  type BeltCorrectionSession,
} from "./belt-correction-session.ts";
import {
  trackBeltDiagnosticEdits,
  type BeltDiagnosticEditSummary,
} from "./belt-diagnostic-edit-tracking.ts";

export type BeltRepairDiagnosticStatus =
  "first-report" | "continuing" | "returned" | "ambiguous";

export type BeltRepairHistoryDiagnostic = {
  status: BeltRepairDiagnosticStatus;
  field: string;
  line: number;
  message: string;
  fix: string;
  earlierRevision?: number;
  resolvedAtRevision?: number;
  candidateRevisions?: number[];
};

export type BeltRepairHistoryRevision = {
  revision: number;
  ok: boolean;
  syntaxFailure: boolean;
  diagnostics: BeltRepairHistoryDiagnostic[];
  resolved: BeltProblem[];
  deferred: BeltProblem[];
  correctionSession?: BeltCorrectionSession;
  editSummary?: BeltDiagnosticEditSummary;
};

export type BeltRepairUndoHistory = {
  revisionCount: number;
  currentOk: boolean;
  currentRevision: number;
  diagnostics: BeltRepairHistoryDiagnostic[];
  resolved: BeltProblem[];
  deferred: BeltProblem[];
  revisions: BeltRepairHistoryRevision[];
};

type KeyHistory = {
  active: boolean;
  lastActiveRevision: number;
  lastResolvedRevision?: number;
  revisions: number[];
  everAmbiguous: boolean;
  lastProblems: BeltProblem[];
};

type ParsedRevision = {
  revision: number;
  text: string;
  result: ReadBeltResult;
};

const SYNTAX_FAILURE_MESSAGES = new Set([
  "Tab indentation is not supported.",
  "YAML directives and document markers are not supported.",
  "Unexpected indentation.",
  "Unexpected indentation or multiple documents.",
  "Expected a mapping entry.",
  "Duplicate mapping key.",
  "Nested sequence indicators are not supported.",
  "Block scalars are not supported.",
  "Malformed quoted scalar.",
  "Unsupported YAML feature.",
  "Complex keys or malformed flow syntax are not supported.",
  "Malformed flow collection.",
  "Multiline scalars are not supported.",
  "Mapping keys must be safe strings.",
  "Maximum nesting depth exceeded.",
  "Belt is empty.",
  "Belt exceeds the maximum size.",
  "Belt text could not be parsed.",
]);

function copyProblem(problem: BeltProblem): BeltProblem {
  return {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
}

function fieldSegments(field: string): (string | number)[] | undefined {
  if (!field.startsWith("items[")) return undefined;
  const segments: (string | number)[] = [];
  const pattern = /(?:^|\.)([^.[\]]+)|\[(\d+)\]/g;
  for (const match of field.matchAll(pattern)) {
    segments.push(match[2] === undefined ? match[1]! : Number(match[2]));
  }
  return segments.length > 1 ? segments : undefined;
}

function normalizedField(field: string): string {
  return field.replace(/\[\d+\]/g, "[]");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}

function diagnosticContext(
  item: unknown,
  segments: (string | number)[],
): unknown {
  if (item === null || typeof item !== "object") return item;
  const record = item as Record<string, unknown>;
  if (segments[2] !== "tools" || typeof segments[3] !== "number") {
    // The item position separates otherwise identical siblings. Mutable skill
    // metadata is deliberately excluded so edits do not change field identity.
    return [record.kind];
  }
  // Package pins and sibling positions can change while a fingerprint
  // diagnostic persists. Match the tool by its server and name instead.
  const tools = record.tools;
  const tool = Array.isArray(tools) ? tools[segments[3]] : undefined;
  const toolName =
    tool !== null && typeof tool === "object"
      ? (tool as Record<string, unknown>).name
      : undefined;
  return [record.kind, record.server, toolName];
}

function fallbackKey(problem: BeltProblem): string {
  return JSON.stringify([
    normalizedField(problem.field),
    problem.message,
    problem.fix,
    "source context unavailable",
  ]);
}

function parseRoot(text: string): { ok: true; root: unknown } | { ok: false } {
  try {
    const document = parseDocument(text, { schema: "core", uniqueKeys: true });
    if (document.errors.length > 0) return { ok: false };
    return { ok: true, root: document.toJS({ maxAliasCount: 100 }) };
  } catch {
    return { ok: false };
  }
}

function isSyntaxFailure(
  result: ReadBeltResult,
  parsed: { ok: true; root: unknown } | { ok: false },
): boolean {
  if (result.ok) return false;
  if (!parsed.ok) return true;
  if (
    result.problems.some((problem) =>
      SYNTAX_FAILURE_MESSAGES.has(problem.message),
    )
  ) {
    return true;
  }
  if (
    result.problems.length === 1 &&
    result.problems[0]!.field === "$" &&
    result.problems[0]!.message === "Expected a mapping."
  ) {
    return true;
  }
  return false;
}

function problemKey(
  problem: BeltProblem,
  parsed: { ok: true; root: unknown } | { ok: false },
  prefix: "field:" | "syntax:",
): string {
  if (prefix === "syntax:") {
    return `syntax:${fallbackKey(problem)}`;
  }
  if (!parsed.ok) return `field:${fallbackKey(problem)}`;
  const segments = fieldSegments(problem.field);
  if (!segments) return `field:${fallbackKey(problem)}`;
  const items = (parsed.root as Record<string, unknown> | null)?.items;
  const itemIndex = segments[1];
  if (
    !Array.isArray(items) ||
    typeof itemIndex !== "number" ||
    !items[itemIndex]
  ) {
    return `field:${fallbackKey(problem)}`;
  }
  const context = diagnosticContext(items[itemIndex], segments);
  return `field:${JSON.stringify([
    normalizedField(problem.field),
    problem.message,
    problem.fix,
    canonicalize(context),
  ])}`;
}

function countKeys(entries: readonly { key: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.key, (counts.get(entry.key) ?? 0) + 1);
  }
  return counts;
}

function classifyAndRecord(
  entries: readonly { key: string; problem: BeltProblem }[],
  historyMap: Map<string, KeyHistory>,
  revision: number,
  options: { preserveUnseenActive: boolean },
): {
  diagnostics: BeltRepairHistoryDiagnostic[];
  resolved: BeltProblem[];
  deferred: BeltProblem[];
} {
  const counts = countKeys(entries);
  const presentKeys = new Set(counts.keys());
  const resolved: BeltProblem[] = [];
  const deferred: BeltProblem[] = [];

  for (const [key, state] of historyMap.entries()) {
    if (!state.active || presentKeys.has(key)) continue;
    if (options.preserveUnseenActive) {
      for (const problem of state.lastProblems) {
        deferred.push(copyProblem(problem));
      }
    } else {
      state.active = false;
      state.lastResolvedRevision = revision;
      for (const problem of state.lastProblems) {
        resolved.push(copyProblem(problem));
      }
    }
  }

  const nextProblemsByKey = new Map<string, BeltProblem[]>();
  const diagnostics: BeltRepairHistoryDiagnostic[] = [];

  for (const { key, problem } of entries) {
    const copied = copyProblem(problem);
    const list = nextProblemsByKey.get(key) ?? [];
    list.push(copied);
    nextProblemsByKey.set(key, list);

    const state = historyMap.get(key);
    const count = counts.get(key) ?? 1;

    if (count > 1) {
      const diag: BeltRepairHistoryDiagnostic = {
        status: "ambiguous",
        field: copied.field,
        line: copied.line,
        message: copied.message,
        fix: copied.fix,
      };
      if (state) {
        diag.candidateRevisions = [...state.revisions];
      }
      diagnostics.push(diag);
      continue;
    }

    if (!state) {
      diagnostics.push({
        status: "first-report",
        field: copied.field,
        line: copied.line,
        message: copied.message,
        fix: copied.fix,
      });
      continue;
    }

    if (state.everAmbiguous) {
      diagnostics.push({
        status: "ambiguous",
        field: copied.field,
        line: copied.line,
        message: copied.message,
        fix: copied.fix,
        candidateRevisions: [...state.revisions],
      });
      continue;
    }

    if (state.active) {
      diagnostics.push({
        status: "continuing",
        field: copied.field,
        line: copied.line,
        message: copied.message,
        fix: copied.fix,
        earlierRevision: state.lastActiveRevision,
      });
      continue;
    }

    const diag: BeltRepairHistoryDiagnostic = {
      status: "returned",
      field: copied.field,
      line: copied.line,
      message: copied.message,
      fix: copied.fix,
      earlierRevision: state.lastActiveRevision,
    };
    if (state.lastResolvedRevision !== undefined) {
      diag.resolvedAtRevision = state.lastResolvedRevision;
    }
    diagnostics.push(diag);
  }

  for (const [key, problems] of nextProblemsByKey.entries()) {
    const count = counts.get(key) ?? 1;
    const state = historyMap.get(key);
    if (!state) {
      historyMap.set(key, {
        active: true,
        lastActiveRevision: revision,
        revisions: [revision],
        everAmbiguous: count > 1,
        lastProblems: problems,
      });
    } else {
      state.active = true;
      state.lastActiveRevision = revision;
      if (state.revisions.at(-1) !== revision) {
        state.revisions.push(revision);
      }
      if (count > 1) {
        state.everAmbiguous = true;
      }
      state.lastProblems = problems;
    }
  }

  return { diagnostics, resolved, deferred };
}

/**
 * Build a pure diagnostic undo/redo history over supplied belt document
 * revisions. Uses `readBelt`, `compareBeltCorrectionSession`, and
 * `trackBeltDiagnosticEdits` without mutating inputs or exposing any partial
 * belt. Temporary syntax failures defer previously active field errors instead
 * of marking them resolved.
 */
export function buildBeltRepairUndoHistory(
  revisions: readonly string[],
  mode: "local" | "portable" = "portable",
): BeltRepairUndoHistory {
  if (revisions.length === 0) {
    return {
      revisionCount: 0,
      currentOk: false,
      currentRevision: -1,
      diagnostics: [],
      resolved: [],
      deferred: [],
      revisions: [],
    };
  }

  const fieldHistory = new Map<string, KeyHistory>();
  const syntaxHistory = new Map<string, KeyHistory>();
  const historyRevisions: BeltRepairHistoryRevision[] = [];

  let previousRevision: ParsedRevision | undefined;
  let lastParseable: ParsedRevision | undefined;

  for (let revision = 0; revision < revisions.length; revision++) {
    const text = revisions[revision]!;
    const result = readBelt(text, mode);
    const parsed = result.ok
      ? { ok: true as const, root: null }
      : parseRoot(text);
    const syntaxFailure = isSyntaxFailure(result, parsed);
    const editSummary = previousRevision
      ? trackBeltDiagnosticEdits(previousRevision.result, result)
      : undefined;

    if (syntaxFailure) {
      const syntaxEntries = result.ok
        ? []
        : result.problems.map((problem) => ({
            key: problemKey(problem, parsed, "syntax:"),
            problem,
          }));
      const syntaxUpdate = classifyAndRecord(
        syntaxEntries,
        syntaxHistory,
        revision,
        { preserveUnseenActive: false },
      );

      // Defer every active field error; do not resolve any field diagnostic
      // while the document cannot be parsed and validated.
      const deferred: BeltProblem[] = [];
      for (const state of fieldHistory.values()) {
        if (!state.active) continue;
        for (const problem of state.lastProblems) {
          deferred.push(copyProblem(problem));
        }
      }

      const entry: BeltRepairHistoryRevision = {
        revision,
        ok: false,
        syntaxFailure: true,
        diagnostics: syntaxUpdate.diagnostics,
        resolved: syntaxUpdate.resolved,
        deferred,
      };
      if (editSummary) entry.editSummary = editSummary;
      historyRevisions.push(entry);
      previousRevision = { revision, text, result };
      continue;
    }

    // Document parsed and was validated (either ok: true or field errors).
    const correctionSession = lastParseable
      ? compareBeltCorrectionSession(
          lastParseable.result,
          lastParseable.text,
          result,
          text,
        )
      : undefined;

    // Resolve any active syntax errors now that the document parses again.
    const syntaxClear = classifyAndRecord([], syntaxHistory, revision, {
      preserveUnseenActive: false,
    });

    const fieldEntries = result.ok
      ? []
      : result.problems.map((problem) => ({
          key: problemKey(problem, parsed, "field:"),
          problem,
        }));
    const fieldUpdate = classifyAndRecord(
      fieldEntries,
      fieldHistory,
      revision,
      { preserveUnseenActive: false },
    );

    const entry: BeltRepairHistoryRevision = {
      revision,
      ok: result.ok,
      syntaxFailure: false,
      diagnostics: fieldUpdate.diagnostics,
      resolved: [...syntaxClear.resolved, ...fieldUpdate.resolved],
      deferred: [],
    };
    if (correctionSession) entry.correctionSession = correctionSession;
    if (editSummary) entry.editSummary = editSummary;
    historyRevisions.push(entry);

    const current: ParsedRevision = { revision, text, result };
    previousRevision = current;
    lastParseable = current;
  }

  const latest = historyRevisions.at(-1)!;
  return {
    revisionCount: historyRevisions.length,
    currentOk: latest.ok,
    currentRevision: latest.revision,
    diagnostics: latest.diagnostics,
    resolved: latest.resolved,
    deferred: latest.deferred,
    revisions: historyRevisions,
  };
}
