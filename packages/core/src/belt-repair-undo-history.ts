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
  recoveryKeys: string[];
  active: boolean;
  lastActiveRevision: number;
  lastResolvedRevision?: number;
  revisions: number[];
  everAmbiguous: boolean;
  lastProblems: BeltProblem[];
};

type DiagnosticEntry = {
  key: string;
  recoveryKeys: string[];
  problem: BeltProblem;
  ambiguous?: boolean;
};

type SkillNameHistory = {
  byFolder: Map<string, number>;
  uniqueFolder?: string;
};

type SkillCommitIdentity = { id: number; ambiguous: boolean };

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

function usableIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

// Track all occurrences, including skills whose commits are already valid.
function skillCommitIdentities(
  items: readonly unknown[],
  history: Map<string, SkillNameHistory>,
): Map<number, SkillCommitIdentity> {
  const groups = new Map<string, { index: number; folder: string }[]>();
  items.forEach((candidate, index) => {
    const item = candidate as Record<string, unknown> | null;
    if (item?.kind !== "skill" || !usableIdentity(item.name)) return;
    const group = groups.get(item.name) ?? [];
    group.push({ index, folder: JSON.stringify([item.repo, item.path]) });
    groups.set(item.name, group);
  });

  const identities = new Map<number, SkillCommitIdentity>();
  for (const [name, group] of groups) {
    const previous = history.get(name);
    const byFolder = previous?.byFolder ?? new Map<string, number>();
    const current = group.length === 1 ? group[0]!.folder : undefined;
    // A unique name can follow a repository edit. When namesakes coexist,
    // keep each folder's identity even across repairs and later removals.
    if (
      current !== undefined &&
      previous?.uniqueFolder !== undefined &&
      !byFolder.has(current)
    ) {
      byFolder.set(current, byFolder.get(previous.uniqueFolder)!);
      byFolder.delete(previous.uniqueFolder);
    }
    history.set(name, { byFolder, uniqueFolder: current });

    const seen = new Map<string, SkillCommitIdentity>();
    for (const { index, folder } of group) {
      let identity = seen.get(folder);
      if (identity) {
        // All occurrences share this flag, even if only one has an error.
        identity.ambiguous = true;
      } else {
        const id = byFolder.get(folder) ?? byFolder.size;
        byFolder.set(folder, id);
        identity = { id, ambiguous: false };
        seen.set(folder, identity);
      }
      identities.set(index, identity);
    }
  }
  return identities;
}

function serverIdentity(item: Record<string, unknown>): string | null {
  for (const field of ["server", "package", "url"]) {
    const value = item[field];
    if (usableIdentity(value)) return `${field}:${value}`;
  }
  return null;
}

function diagnosticContext(
  item: unknown,
  segments: (string | number)[],
): unknown {
  if (item === null || typeof item !== "object") return item;
  const record = item as Record<string, unknown>;
  if (record.kind === "skill") {
    return usableIdentity(record.name)
      ? [record.kind, record.name]
      : [record.kind, record.repo, record.path];
  }
  if (record.kind === "tool") {
    const tools = record.tools;
    const toolIndex = segments[3];
    const tool =
      Array.isArray(tools) && typeof toolIndex === "number"
        ? tools[toolIndex]
        : undefined;
    const toolName =
      tool !== null && typeof tool === "object"
        ? (tool as Record<string, unknown>).name
        : undefined;
    return [record.kind, serverIdentity(record), toolName];
  }
  return [record.kind];
}

function fallbackKey(problem: BeltProblem): string {
  return JSON.stringify([
    normalizedField(problem.field),
    problem.message,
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

function fieldEntries(
  problems: readonly BeltProblem[],
  root: unknown,
  skillHistory: Map<string, SkillNameHistory>,
): DiagnosticEntry[] {
  const source = (root as Record<string, unknown> | null)?.items;
  const items = Array.isArray(source) ? source : [];
  const skills = skillCommitIdentities(items, skillHistory);
  return problems.map((problem) => {
    const segments = fieldSegments(problem.field);
    const index = segments?.[1];
    if (!segments || typeof index !== "number" || !items[index]) {
      return {
        key: `field:${fallbackKey(problem)}`,
        problem,
        recoveryKeys: [],
      };
    }

    const item = items[index];
    const field = normalizedField(problem.field);
    const skill = field === "items[].commit" ? skills.get(index) : undefined;
    const context = skill
      ? [item.kind, item.name, "folder", skill.id]
      : diagnosticContext(item, segments);
    return {
      key: `field:${JSON.stringify([field, problem.message, canonicalize(context)])}`,
      recoveryKeys: recoveryKeys(problem, item, segments),
      ambiguous: skill?.ambiguous,
      problem,
    };
  });
}

function recoveryKeys(
  problem: BeltProblem,
  item: Record<string, unknown>,
  segments: (string | number)[],
): string[] {
  // Missing values serialize as null in arrays and cannot identify a rename.
  const prefix = [normalizedField(problem.field), problem.message, item.kind];
  if (
    item.kind === "skill" &&
    usableIdentity(item.repo) &&
    usableIdentity(item.path)
  ) {
    return [JSON.stringify([...prefix, item.repo, item.path])];
  }
  if (item.kind !== "tool" || !Array.isArray(item.tools)) return [];

  const toolIndex = segments[3];
  const tool =
    typeof toolIndex === "number" ? item.tools[toolIndex] : undefined;
  const candidates: Record<string, unknown> = {
    server: item.server,
    name: tool !== null && typeof tool === "object" ? tool.name : undefined,
    package: item.package,
    url: item.url,
  };
  const keys: string[] = [];
  for (const [field, value] of Object.entries(candidates)) {
    if (usableIdentity(value))
      keys.push(JSON.stringify([...prefix, field, value]));
  }
  return keys;
}

function toolIdentityStillPresent(key: string, root: unknown): boolean {
  if (!key.startsWith("field:")) return false;
  try {
    const [, , context] = JSON.parse(key.slice("field:".length)) as [
      string,
      string,
      unknown[],
    ];
    if (!Array.isArray(context) || context[0] !== "tool") return false;
    const items = (root as Record<string, unknown> | null)?.items;
    if (!Array.isArray(items)) return false;
    return items.some((candidate) => {
      if (candidate === null || typeof candidate !== "object") return false;
      const item = candidate as Record<string, unknown>;
      return (
        item.kind === "tool" &&
        serverIdentity(item) === context[1] &&
        Array.isArray(item.tools) &&
        item.tools.some(
          (tool) =>
            tool !== null &&
            typeof tool === "object" &&
            (tool as Record<string, unknown>).name === context[2],
        )
      );
    });
  } catch {
    return false;
  }
}

function classifyAndRecord(
  entries: readonly DiagnosticEntry[],
  historyMap: Map<string, KeyHistory>,
  revision: number,
  options: { preserveUnseenActive: boolean; currentRoot?: unknown },
): {
  diagnostics: BeltRepairHistoryDiagnostic[];
  resolved: BeltProblem[];
  deferred: BeltProblem[];
} {
  const presentKeys = new Set<string>();
  const ambiguousKeys = new Set<string>();
  for (const { key, ambiguous } of entries) {
    if (ambiguous || presentKeys.has(key)) ambiguousKeys.add(key);
    presentKeys.add(key);
  }

  const oldByRecovery = new Map<string, Set<string>>();
  const newByRecovery = new Map<string, Set<string>>();
  for (const [key, state] of historyMap) {
    if (
      state.active &&
      state.recoveryKeys.length > 0 &&
      !presentKeys.has(key)
    ) {
      for (const candidate of state.recoveryKeys) {
        const list = oldByRecovery.get(candidate) ?? new Set<string>();
        list.add(key);
        oldByRecovery.set(candidate, list);
      }
    }
  }
  for (const { key, recoveryKeys: candidates } of entries) {
    if (!historyMap.has(key)) {
      for (const candidate of candidates) {
        const list = newByRecovery.get(candidate) ?? new Set<string>();
        list.add(key);
        newByRecovery.set(candidate, list);
      }
    }
  }
  const oldMatches = new Map<string, Set<string>>();
  const newMatches = new Map<string, Set<string>>();
  for (const [candidate, oldKeys] of oldByRecovery) {
    const newKeys = newByRecovery.get(candidate) ?? new Set<string>();
    for (const oldKey of oldKeys) {
      if (
        options.currentRoot !== undefined &&
        toolIdentityStillPresent(oldKey, options.currentRoot)
      ) {
        continue;
      }
      for (const newKey of newKeys) {
        const matches = oldMatches.get(oldKey) ?? new Set<string>();
        matches.add(newKey);
        oldMatches.set(oldKey, matches);
        const reverseMatches = newMatches.get(newKey) ?? new Set<string>();
        reverseMatches.add(oldKey);
        newMatches.set(newKey, reverseMatches);
      }
    }
  }
  for (const [oldKey, newKeys] of oldMatches) {
    if (newKeys.size !== 1) continue;
    const newKey = newKeys.values().next().value as string;
    if (newMatches.get(newKey)?.size !== 1) continue;
    const state = historyMap.get(oldKey);
    if (!state || historyMap.has(newKey)) continue;
    historyMap.delete(oldKey);
    historyMap.set(newKey, state);
  }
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

  const nextProblemsByKey = new Map<
    string,
    { problems: BeltProblem[]; recoveryKeys: string[] }
  >();
  const diagnostics: BeltRepairHistoryDiagnostic[] = [];

  for (const { key, problem, recoveryKeys } of entries) {
    const copied = copyProblem(problem);
    const group = nextProblemsByKey.get(key) ?? { problems: [], recoveryKeys };
    group.problems.push(copied);
    nextProblemsByKey.set(key, group);

    const state = historyMap.get(key);
    if (ambiguousKeys.has(key)) {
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

  for (const [key, { problems, recoveryKeys }] of nextProblemsByKey) {
    const state = historyMap.get(key);
    if (!state) {
      historyMap.set(key, {
        recoveryKeys,
        active: true,
        lastActiveRevision: revision,
        revisions: [revision],
        everAmbiguous: ambiguousKeys.has(key),
        lastProblems: problems,
      });
    } else {
      state.recoveryKeys = recoveryKeys;
      state.active = true;
      state.lastActiveRevision = revision;
      if (state.revisions.at(-1) !== revision) {
        state.revisions.push(revision);
      }
      if (ambiguousKeys.has(key)) {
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
  const skillHistory = new Map<string, SkillNameHistory>();
  const historyRevisions: BeltRepairHistoryRevision[] = [];

  let previousRevision: ParsedRevision | undefined;
  let lastParseable: ParsedRevision | undefined;

  for (let revision = 0; revision < revisions.length; revision++) {
    const text = revisions[revision]!;
    const result = readBelt(text, mode);
    const parsed = result.ok
      ? { ok: true as const, root: result.belt }
      : parseRoot(text);
    const syntaxFailure = isSyntaxFailure(result, parsed);
    const editSummary = previousRevision
      ? trackBeltDiagnosticEdits(previousRevision.result, result)
      : undefined;

    if (syntaxFailure) {
      const syntaxEntries = result.ok
        ? []
        : result.problems.map((problem) => ({
            key: `syntax:${fallbackKey(problem)}`,
            problem,
            recoveryKeys: [],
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

    const currentRoot = parsed.ok ? parsed.root : undefined;
    const fieldUpdate = classifyAndRecord(
      fieldEntries(result.ok ? [] : result.problems, currentRoot, skillHistory),
      fieldHistory,
      revision,
      {
        preserveUnseenActive: false,
        currentRoot,
      },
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
