/** Tracks a reader's place while correcting an invalid belt across edits. */

import { parseDocument } from "yaml";
import type {
  BeltProblem,
  ReadBeltResult,
} from "../../core/src/belt-reader.ts";
import {
  readBeltWithDiagnosticColumns,
  type LocatedBeltProblem,
  type LocateBeltDiagnosticsResult,
} from "../../core/src/belt-diagnostic-column-locator.ts";
import {
  trackBeltDiagnosticEdits,
  type BeltDiagnosticEditSummary,
} from "../../core/src/belt-diagnostic-edit-tracking.ts";
import { orderBeltProblemsBySourceLine } from "../../core/src/belt-diagnostic-source-order.ts";
import {
  BELT_PROBLEM_LINE_ALL_ACTION,
  BELT_PROBLEM_LINE_NEXT_ACTION,
  BELT_PROBLEM_LINE_PREVIOUS_ACTION,
  createBeltProblemLineNavigation,
  type BeltProblemLineNavigation,
} from "./belt-problem-line-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_CORRECTION_PREVIOUS_ACTION = "belt-correction-previous";
export const BELT_CORRECTION_NEXT_ACTION = "belt-correction-next";
export const BELT_CORRECTION_ALL_ACTION = "belt-correction-all";
export const BELT_CORRECTION_SELECT_ACTION = "belt-correction-select";
export const BELT_CORRECTION_BACK_ACTION = "belt-correction-back";

export type BeltCorrectionStatus =
  "initial" | "unchanged" | "moved" | "next" | "ambiguous" | "valid";

export type BeltCorrectionLocationState = {
  status: BeltCorrectionStatus;
  ok: boolean;
  current: LocatedBeltProblem | null;
  candidates: LocatedBeltProblem[];
  previous: LocatedBeltProblem | null;
  problems: LocatedBeltProblem[];
  tracking: BeltDiagnosticEditSummary | null;
  explanation: string;
  documentWide: boolean;
};

export type BeltCorrectionNextLocationOptions = {
  initialIndex?: number;
  initialField?: string;
};

export type BeltCorrectionNextLocation = {
  state(): BeltCorrectionLocationState;
  update(nextText: string): BeltCorrectionLocationState;
  handle(values: ActionValues): BeltCorrectionLocationState;
  view(): PickerView;
  lineNavigation(): BeltProblemLineNavigation | null;
};

type OrderedLocatedProblem = {
  problem: LocatedBeltProblem;
  order: number;
};

type ItemContextMatch = {
  problem: LocatedBeltProblem;
  key: string;
};

const MAX_ALIAS_COUNT = 100;

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function copyLocatedProblem(problem: LocatedBeltProblem): LocatedBeltProblem {
  const copy: LocatedBeltProblem = {
    line: problem.line,
    field: problem.field,
    message: problem.message,
    fix: problem.fix,
  };
  if (problem.column !== undefined) {
    copy.column = problem.column;
  }
  return copy;
}

function toReadBeltResult(result: LocateBeltDiagnosticsResult): ReadBeltResult {
  if (result.ok) {
    return result;
  }
  return {
    ok: false,
    problems: result.problems.map((problem) => ({
      line: problem.line,
      field: problem.field,
      message: problem.message,
      fix: problem.fix,
    })),
  };
}

function sortProblemsInSourceOrder(
  problems: readonly LocatedBeltProblem[],
): LocatedBeltProblem[] {
  if (problems.length === 0) return [];
  const grouped = orderBeltProblemsBySourceLine({
    ok: false,
    problems: problems.map((p) => ({
      line: p.line,
      field: p.field,
      message: p.message,
      fix: p.fix,
    })),
  });

  // Match each located problem faithfully to its source line while ordering
  // same-line diagnostics by column when available, then readBelt order.
  const byLine = new Map<number, OrderedLocatedProblem[]>();
  problems.forEach((problem, order) => {
    const list = byLine.get(problem.line) ?? [];
    list.push({ problem, order });
    byLine.set(problem.line, list);
  });

  const ordered: LocatedBeltProblem[] = [];
  for (const group of grouped) {
    const entries = byLine.get(group.line) ?? [];
    entries.sort(
      (a, b) =>
        (a.problem.column ?? Number.MAX_SAFE_INTEGER) -
          (b.problem.column ?? Number.MAX_SAFE_INTEGER) || a.order - b.order,
    );
    for (const entry of entries) {
      ordered.push(copyLocatedProblem(entry.problem));
    }
  }
  return ordered;
}

function problemSignature(problem: BeltProblem): string {
  return JSON.stringify([problem.field, problem.message, problem.fix]);
}

function sameProblem(a: LocatedBeltProblem, b: LocatedBeltProblem): boolean {
  return (
    a.line === b.line &&
    a.column === b.column &&
    a.field === b.field &&
    a.message === b.message &&
    a.fix === b.fix
  );
}

function formatLocation(problem: LocatedBeltProblem): string {
  if (problem.field === "$") {
    return problem.line > 0 ? `document (line ${problem.line})` : "document";
  }
  return problem.column !== undefined
    ? `line ${problem.line}, column ${problem.column}`
    : `line ${problem.line}`;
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

function deleteFieldContext(
  item: unknown,
  segments: (string | number)[],
): unknown {
  const cloned = structuredClone(item);
  let current: unknown = cloned;
  for (let index = 2; index < segments.length - 1; index++) {
    const segment = segments[index]!;
    if (current === null || typeof current !== "object") return cloned;
    current = (current as Record<string | number, unknown>)[segment];
  }
  const last = segments.at(-1)!;
  if (
    current !== null &&
    typeof current === "object" &&
    !Array.isArray(current)
  ) {
    delete (current as Record<string | number, unknown>)[last];
  }
  return cloned;
}

function parseRootSafely(text: string): Record<string, unknown> | null {
  try {
    const document = parseDocument(text, { schema: "core", uniqueKeys: true });
    if (document.errors.length > 0) return null;
    const value: unknown = document.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function itemContextKey(
  root: Record<string, unknown> | null,
  problem: BeltProblem,
): string | null {
  if (!root) return null;
  const segments = fieldSegments(problem.field);
  if (!segments) return null;
  const items = root.items;
  const itemIndex = segments[1];
  if (!Array.isArray(items) || typeof itemIndex !== "number") return null;
  const item: unknown = items[itemIndex];
  if (item === null || typeof item !== "object") return null;
  const context = deleteFieldContext(item, segments);
  return JSON.stringify([
    normalizedField(problem.field),
    problem.message,
    problem.fix,
    canonicalize(context),
  ]);
}

function itemIdentityKey(
  root: Record<string, unknown> | null,
  problem: BeltProblem,
): string | null {
  if (!root) return null;
  const segments = fieldSegments(problem.field);
  if (!segments) return null;
  const items = root.items;
  const itemIndex = segments[1];
  if (!Array.isArray(items) || typeof itemIndex !== "number") return null;
  const item: unknown = items[itemIndex];
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const record = item as Record<string, unknown>;
  const identityField = record.kind === "skill" ? "name" : "server";
  const identity = record[identityField];
  return typeof identity === "string"
    ? JSON.stringify([record.kind, identity])
    : null;
}

function identityIsUnique(
  root: Record<string, unknown> | null,
  identity: string,
): boolean {
  if (!root || !Array.isArray(root.items)) return false;
  let count = 0;
  for (const item of root.items) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    const identityField = record.kind === "skill" ? "name" : "server";
    if (
      typeof record[identityField] === "string" &&
      JSON.stringify([record.kind, record[identityField]]) === identity &&
      ++count > 1
    ) {
      return false;
    }
  }
  return count === 1;
}

function itemContextWithoutIdentityKey(
  root: Record<string, unknown> | null,
  problem: BeltProblem,
): string | null {
  if (!root) return null;
  const segments = fieldSegments(problem.field);
  if (!segments) return null;
  const items = root.items;
  const itemIndex = segments[1];
  if (!Array.isArray(items) || typeof itemIndex !== "number") return null;
  const item: unknown = items[itemIndex];
  if (item === null || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const record = item as Record<string, unknown>;
  const identityField = record.kind === "skill" ? "name" : "server";
  const context = deleteFieldContext(item, segments);
  if (
    context === null ||
    typeof context !== "object" ||
    Array.isArray(context)
  ) {
    return null;
  }
  delete (context as Record<string, unknown>)[identityField];
  return JSON.stringify([
    normalizedField(problem.field),
    problem.message,
    problem.fix,
    canonicalize(context),
  ]);
}

function sameItemContext(
  previousRoot: Record<string, unknown> | null,
  nextRoot: Record<string, unknown> | null,
  previous: LocatedBeltProblem,
  next: LocatedBeltProblem,
): boolean {
  const previousIdentity = itemIdentityKey(previousRoot, previous);
  const nextIdentity = itemIdentityKey(nextRoot, next);
  if (previousIdentity !== null || nextIdentity !== null) {
    if (
      previousIdentity !== null &&
      previousIdentity === nextIdentity &&
      identityIsUnique(previousRoot, previousIdentity) &&
      identityIsUnique(nextRoot, nextIdentity)
    ) {
      return true;
    }
    if (previousIdentity !== null && previousIdentity === nextIdentity) {
      const previousContext = itemContextKey(previousRoot, previous);
      return (
        previousContext !== null &&
        previousContext === itemContextKey(nextRoot, next)
      );
    }
    const previousSegments = fieldSegments(previous.field);
    const nextSegments = fieldSegments(next.field);
    const nextItemIndex = nextSegments?.[1];
    if (
      previousIdentity !== null &&
      nextIdentity !== null &&
      previousSegments?.[1] === nextItemIndex &&
      typeof nextItemIndex === "number"
    ) {
      const nextItems = nextRoot?.items;
      if (Array.isArray(nextItems)) {
        const previousIdentityStillExistsElsewhere = nextItems.some(
          (item, index) => {
            if (index === nextItemIndex) return false;
            if (
              item === null ||
              typeof item !== "object" ||
              Array.isArray(item)
            ) {
              return false;
            }
            const record = item as Record<string, unknown>;
            const identityField = record.kind === "skill" ? "name" : "server";
            return (
              typeof record[identityField] === "string" &&
              JSON.stringify([record.kind, record[identityField]]) ===
                previousIdentity
            );
          },
        );
        if (previousIdentityStillExistsElsewhere) return false;
      }
      const previousContext = itemContextWithoutIdentityKey(
        previousRoot,
        previous,
      );
      return (
        previousContext !== null &&
        previousContext === itemContextWithoutIdentityKey(nextRoot, next)
      );
    }
    return false;
  }
  const previousContext = itemContextKey(previousRoot, previous);
  return (
    previousContext === null ||
    itemContextKey(nextRoot, next) === previousContext
  );
}

function pickNextInSourceOrder(
  previous: LocatedBeltProblem,
  previousOrdered: readonly LocatedBeltProblem[],
  orderedCurrent: readonly LocatedBeltProblem[],
): { problem: LocatedBeltProblem; wrapped: boolean } {
  const previousIndex = previousOrdered.findIndex((problem) =>
    sameProblem(problem, previous),
  );
  if (previousIndex !== -1) {
    for (const priorCandidate of previousOrdered.slice(previousIndex + 1)) {
      const currentCandidate = orderedCurrent.find(
        (problem) =>
          problem.field === priorCandidate.field &&
          problemSignature(problem) === problemSignature(priorCandidate),
      );
      if (currentCandidate) {
        return { problem: currentCandidate, wrapped: false };
      }
    }
  }
  return { problem: orderedCurrent[0]!, wrapped: true };
}

function action(values: ActionValues): string | null {
  const entries = values.action;
  return Array.isArray(entries) && entries.length === 1
    ? (entries[0] ?? null)
    : null;
}

function singleValue(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return Array.isArray(entries) && entries.length === 1
    ? (entries[0] ?? null)
    : null;
}

function renderProblemDetails(problem: LocatedBeltProblem): ViewNode {
  const children: ViewNode[] = [
    el("dt", {}, "Location"),
    el("dd", {}, formatLocation(problem)),
    el("dt", {}, "Field"),
    el("dd", {}, el("code", {}, cleanText(problem.field))),
    el("dt", {}, "Problem"),
    el("dd", {}, cleanText(problem.message)),
    el("dt", {}, "Suggested fix"),
    el("dd", {}, cleanText(problem.fix)),
  ];
  return el("dl", {}, ...children);
}

/**
 * Create a local correction navigator that preserves the reader's place across
 * edits without modifying the source text, saving files, or exposing partial
 * belt content.
 */
export function createBeltCorrectionNextLocation(
  initialText: string,
  mode: "local" | "portable",
  options: BeltCorrectionNextLocationOptions = {},
): BeltCorrectionNextLocation {
  let currentText = initialText;
  let currentLocated = readBeltWithDiagnosticColumns(initialText, mode);
  let orderedProblems: LocatedBeltProblem[] = currentLocated.ok
    ? []
    : sortProblemsInSourceOrder(currentLocated.problems);
  let lineNav: BeltProblemLineNavigation | null = currentLocated.ok
    ? null
    : createBeltProblemLineNavigation({
        status: "invalid",
        problems: orderedProblems.map((p) => ({
          line: p.line,
          field: p.field,
          message: p.message,
          fix: p.fix,
        })),
      });
  let showingAll = false;

  function pickInitialProblem(
    problems: readonly LocatedBeltProblem[],
  ): LocatedBeltProblem | null {
    if (problems.length === 0) return null;
    if (options.initialField !== undefined) {
      const match = problems.find((p) => p.field === options.initialField);
      if (match) return copyLocatedProblem(match);
    }
    if (options.initialIndex !== undefined) {
      const clamped = Math.max(
        0,
        Math.min(problems.length - 1, options.initialIndex),
      );
      return copyLocatedProblem(problems[clamped]!);
    }
    return copyLocatedProblem(problems[0]!);
  }

  let currentState: BeltCorrectionLocationState = currentLocated.ok
    ? {
        status: "valid",
        ok: true,
        current: null,
        candidates: [],
        previous: null,
        problems: [],
        tracking: null,
        explanation:
          "The belt is valid. Nothing was modified, saved, or loaded.",
        documentWide: false,
      }
    : (() => {
        const focused = pickInitialProblem(orderedProblems);
        const documentWide = orderedProblems.some((p) => p.field === "$");
        return {
          status: "initial",
          ok: false,
          current: focused,
          candidates: [],
          previous: null,
          problems: orderedProblems.map(copyLocatedProblem),
          tracking: null,
          explanation: focused
            ? `Starting at ${formatLocation(focused)} (${focused.field}).`
            : "Belt is invalid.",
          documentWide,
        };
      })();

  function update(nextText: string): BeltCorrectionLocationState {
    const previousText = currentText;
    const previousLocated = currentLocated;
    const previousOrderedProblems = orderedProblems;
    const wasAmbiguous = currentState.status === "ambiguous";
    const previousCandidates = currentState.candidates.map(copyLocatedProblem);
    const previousFocus =
      currentState.current ?? currentState.candidates[0] ?? null;

    currentText = nextText;
    const nextLocated = readBeltWithDiagnosticColumns(nextText, mode);
    currentLocated = nextLocated;
    showingAll = false;

    const tracking = trackBeltDiagnosticEdits(
      toReadBeltResult(previousLocated),
      toReadBeltResult(nextLocated),
    );

    if (nextLocated.ok) {
      orderedProblems = [];
      lineNav = null;
      currentState = {
        status: "valid",
        ok: true,
        current: null,
        candidates: [],
        previous: previousFocus ? copyLocatedProblem(previousFocus) : null,
        problems: [],
        tracking,
        explanation: previousFocus
          ? `All validation problems are resolved (${formatLocation(previousFocus)} cleared). Nothing was saved or loaded.`
          : "The belt is valid. Nothing was modified, saved, or loaded.",
        documentWide: false,
      };
      return state();
    }

    orderedProblems = sortProblemsInSourceOrder(nextLocated.problems);
    const documentWide = orderedProblems.some((p) => p.field === "$");
    const invalidPayload = {
      status: "invalid" as const,
      problems: orderedProblems.map((p) => ({
        line: p.line,
        field: p.field,
        message: p.message,
        fix: p.fix,
      })),
    };
    if (lineNav) {
      lineNav.replaceDocument(invalidPayload);
    } else {
      lineNav = createBeltProblemLineNavigation(invalidPayload);
    }

    // An unresolved ambiguity is a set of possible places, not a selection.
    // Keep that set until the edited document leaves exactly one identity.
    if (wasAmbiguous && previousCandidates.length > 1 && !documentWide) {
      const previousRoot = parseRootSafely(previousText);
      const nextRoot = parseRootSafely(nextText);
      const identities = previousCandidates.map((candidate) => ({
        signature: JSON.stringify([
          normalizedField(candidate.field),
          candidate.message,
          candidate.fix,
        ]),
        identity: itemIdentityKey(previousRoot, candidate),
        context: itemContextKey(previousRoot, candidate),
      }));
      const matches = orderedProblems.filter((problem) => {
        const signature = JSON.stringify([
          normalizedField(problem.field),
          problem.message,
          problem.fix,
        ]);
        const nextIdentity = itemIdentityKey(nextRoot, problem);
        const context = itemContextKey(nextRoot, problem);
        return identities.some(
          (candidateIdentity) =>
            candidateIdentity.signature === signature &&
            (candidateIdentity.identity !== null
              ? candidateIdentity.identity === nextIdentity
              : candidateIdentity.context === null ||
                candidateIdentity.context === context),
        );
      });
      if (matches.length > 1) {
        currentState = {
          status: "ambiguous",
          ok: false,
          current: null,
          candidates: matches.map(copyLocatedProblem),
          previous: previousFocus ? copyLocatedProblem(previousFocus) : null,
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Still have ${matches.length} indistinguishable matches. Choose a candidate instead of guessing.`,
          documentWide,
        };
        return state();
      }
      if (matches.length === 1) {
        const current = copyLocatedProblem(matches[0]!);
        currentState = {
          status: sameProblem(previousFocus!, current) ? "unchanged" : "moved",
          ok: false,
          current,
          candidates: [],
          previous: previousFocus ? copyLocatedProblem(previousFocus) : null,
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `The ambiguous matches now identify one problem at ${formatLocation(current)} (${current.field}).`,
          documentWide,
        };
        return state();
      }
    }

    if (!previousFocus) {
      const next = orderedProblems[0]!;
      currentState = {
        status: "next",
        ok: false,
        current: copyLocatedProblem(next),
        candidates: [],
        previous: null,
        problems: orderedProblems.map(copyLocatedProblem),
        tracking,
        explanation: documentWide
          ? `A document-wide parse error occurred at ${formatLocation(next)}.`
          : `Showing first problem at ${formatLocation(next)} (${next.field}).`,
        documentWide,
      };
      return state();
    }

    const focusSig = problemSignature(previousFocus);

    // 1. Check exact ambiguous matches reported by trackBeltDiagnosticEdits.
    const ambiguousMatches = tracking.ambiguous.filter(
      (entry) =>
        problemSignature({
          line: entry.line ?? 0,
          field: entry.field,
          message: entry.message,
          fix: entry.fix,
        }) === focusSig,
    );
    if (ambiguousMatches.length > 0) {
      const candidates = orderedProblems.filter(
        (p) => problemSignature(p) === focusSig,
      );
      if (candidates.length > 1) {
        currentState = {
          status: "ambiguous",
          ok: false,
          current: null,
          candidates: candidates.map(copyLocatedProblem),
          previous: copyLocatedProblem(previousFocus),
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Found ${candidates.length} indistinguishable matches for ${previousFocus.field}. Choose a candidate instead of guessing.`,
          documentWide,
        };
        return state();
      }
    }

    // 2. Check exact unchanged match.
    const unchangedMatch = tracking.unchanged.find(
      (entry) =>
        entry.previousLine === previousFocus.line &&
        problemSignature({
          line: entry.line ?? 0,
          field: entry.field,
          message: entry.message,
          fix: entry.fix,
        }) === focusSig,
    );
    if (unchangedMatch) {
      const matches = orderedProblems.filter(
        (p) =>
          p.line === unchangedMatch.line && problemSignature(p) === focusSig,
      );
      const previousRoot = parseRootSafely(previousText);
      const nextRoot = parseRootSafely(nextText);
      const contextMatches = matches.filter((problem) => {
        return sameItemContext(previousRoot, nextRoot, previousFocus, problem);
      });
      if (contextMatches.length === 1) {
        const current = copyLocatedProblem(contextMatches[0]!);
        currentState = {
          status: "unchanged",
          ok: false,
          current,
          candidates: [],
          previous: copyLocatedProblem(previousFocus),
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Tracked problem remains at ${formatLocation(current)} (${current.field}).`,
          documentWide,
        };
        return state();
      }
      if (contextMatches.length > 1) {
        currentState = {
          status: "ambiguous",
          ok: false,
          current: null,
          candidates: contextMatches.map(copyLocatedProblem),
          previous: copyLocatedProblem(previousFocus),
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Found ${matches.length} indistinguishable matches for ${previousFocus.field} on line ${unchangedMatch.line}. Choose a candidate instead of guessing.`,
          documentWide,
        };
        return state();
      }
    }

    // 3. Check exact moved match from trackBeltDiagnosticEdits.
    const movedMatch = tracking.moved.find(
      (entry) =>
        entry.previousLine === previousFocus.line &&
        problemSignature({
          line: entry.line ?? 0,
          field: entry.field,
          message: entry.message,
          fix: entry.fix,
        }) === focusSig,
    );
    if (movedMatch) {
      const matches = orderedProblems.filter(
        (p) => p.line === movedMatch.line && problemSignature(p) === focusSig,
      );
      const previousRoot = parseRootSafely(previousText);
      const nextRoot = parseRootSafely(nextText);
      const contextMatches = matches.filter((problem) =>
        sameItemContext(previousRoot, nextRoot, previousFocus, problem),
      );
      if (contextMatches.length === 1) {
        const current = copyLocatedProblem(contextMatches[0]!);
        currentState = {
          status: "moved",
          ok: false,
          current,
          candidates: [],
          previous: copyLocatedProblem(previousFocus),
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Tracked problem moved from ${formatLocation(previousFocus)} to ${formatLocation(current)} (${current.field}).`,
          documentWide,
        };
        return state();
      }
      if (contextMatches.length > 1) {
        currentState = {
          status: "ambiguous",
          ok: false,
          current: null,
          candidates: contextMatches.map(copyLocatedProblem),
          previous: copyLocatedProblem(previousFocus),
          problems: orderedProblems.map(copyLocatedProblem),
          tracking,
          explanation: `Found ${matches.length} indistinguishable matches for ${previousFocus.field} at line ${movedMatch.line}. Choose a candidate instead of guessing.`,
          documentWide,
        };
        return state();
      }
    }

    // 4. If the problem appears disappeared, check whether a reordered item
    // carries the exact same diagnostic and surrounding item context.
    if (previousFocus.field.startsWith("items[") && !documentWide) {
      const prevRoot = parseRootSafely(previousText);
      const currRoot = parseRootSafely(nextText);
      const prevKey = itemContextKey(prevRoot, previousFocus);
      if (prevKey !== null && currRoot !== null) {
        const prevMatches = (
          previousLocated.ok ? [] : previousLocated.problems
        ).filter((p) => itemContextKey(prevRoot, p) === prevKey);
        const currMatches: ItemContextMatch[] = [];
        for (const p of orderedProblems) {
          const key = itemContextKey(currRoot, p);
          if (key === prevKey) {
            currMatches.push({ problem: p, key });
          }
        }
        if (prevMatches.length === 1 && currMatches.length === 1) {
          const current = copyLocatedProblem(currMatches[0]!.problem);
          currentState = {
            status: "moved",
            ok: false,
            current,
            candidates: [],
            previous: copyLocatedProblem(previousFocus),
            problems: orderedProblems.map(copyLocatedProblem),
            tracking,
            explanation: `Tracked problem moved from ${previousFocus.field} (${formatLocation(previousFocus)}) to ${current.field} (${formatLocation(current)}).`,
            documentWide,
          };
          return state();
        }
        if (currMatches.length > 1) {
          const candidates = currMatches.map((m) =>
            copyLocatedProblem(m.problem),
          );
          currentState = {
            status: "ambiguous",
            ok: false,
            current: null,
            candidates,
            previous: copyLocatedProblem(previousFocus),
            problems: orderedProblems.map(copyLocatedProblem),
            tracking,
            explanation: `Found ${candidates.length} indistinguishable matches after reordering for ${normalizedField(previousFocus.field)}. Choose a candidate instead of guessing.`,
            documentWide,
          };
          return state();
        }
      }
    }

    // 5. Problem disappeared or was replaced by a document-wide parse error:
    // offer the next remaining problem in source order and explain the change.
    const nextChoice = pickNextInSourceOrder(
      previousFocus,
      previousOrderedProblems,
      orderedProblems,
    );
    const nextProblem = copyLocatedProblem(nextChoice.problem);
    const reason = documentWide
      ? `Previous problem at ${formatLocation(previousFocus)} (${previousFocus.field}) could not be tracked because of a document-wide parse error. Showing ${formatLocation(nextProblem)} (${nextProblem.field}).`
      : nextChoice.wrapped
        ? `Previous problem at ${formatLocation(previousFocus)} (${previousFocus.field}) disappeared. Wrapped to the first remaining problem in source order at ${formatLocation(nextProblem)} (${nextProblem.field}).`
        : `Previous problem at ${formatLocation(previousFocus)} (${previousFocus.field}) disappeared. Showing the next remaining problem in source order at ${formatLocation(nextProblem)} (${nextProblem.field}).`;

    currentState = {
      status: "next",
      ok: false,
      current: nextProblem,
      candidates: [],
      previous: copyLocatedProblem(previousFocus),
      problems: orderedProblems.map(copyLocatedProblem),
      tracking,
      explanation: reason,
      documentWide,
    };
    return state();
  }

  function moveFocusBy(delta: number): void {
    if (orderedProblems.length === 0) return;
    showingAll = false;
    const base = currentState.current;
    const currentIndex = base
      ? orderedProblems.findIndex((p) => sameProblem(p, base))
      : -1;
    const nextIndex =
      currentIndex === -1
        ? 0
        : Math.max(
            0,
            Math.min(orderedProblems.length - 1, currentIndex + delta),
          );
    const target = copyLocatedProblem(orderedProblems[nextIndex]!);
    currentState = {
      ...currentState,
      status: "next",
      current: target,
      candidates: [],
      explanation: `Showing problem ${nextIndex + 1} of ${orderedProblems.length} at ${formatLocation(target)} (${target.field}).`,
    };
  }

  function handle(values: ActionValues): BeltCorrectionLocationState {
    const requested = action(values);
    if (
      requested === BELT_CORRECTION_PREVIOUS_ACTION ||
      requested === BELT_PROBLEM_LINE_PREVIOUS_ACTION
    ) {
      lineNav?.handle({ action: [BELT_PROBLEM_LINE_PREVIOUS_ACTION] });
      moveFocusBy(-1);
    } else if (
      requested === BELT_CORRECTION_NEXT_ACTION ||
      requested === BELT_PROBLEM_LINE_NEXT_ACTION
    ) {
      lineNav?.handle({ action: [BELT_PROBLEM_LINE_NEXT_ACTION] });
      moveFocusBy(1);
    } else if (
      requested === BELT_CORRECTION_ALL_ACTION ||
      requested === BELT_PROBLEM_LINE_ALL_ACTION
    ) {
      showingAll = true;
      lineNav?.handle({ action: [BELT_PROBLEM_LINE_ALL_ACTION] });
    } else if (requested === BELT_CORRECTION_BACK_ACTION) {
      showingAll = false;
    } else if (requested === BELT_CORRECTION_SELECT_ACTION) {
      const indexText = singleValue(values, "index");
      const field = singleValue(values, "field");
      let selected: LocatedBeltProblem | undefined;
      if (indexText !== null && /^\d+$/.test(indexText)) {
        const idx = Number(indexText);
        if (currentState.status === "ambiguous") {
          selected = currentState.candidates[idx];
        } else {
          selected = orderedProblems[idx];
        }
      } else if (field !== null) {
        selected = (
          currentState.status === "ambiguous"
            ? currentState.candidates
            : orderedProblems
        ).find((p) => p.field === field);
      }
      if (selected) {
        showingAll = false;
        const copy = copyLocatedProblem(selected);
        currentState = {
          ...currentState,
          status: "moved",
          current: copy,
          candidates: [],
          explanation: `Selected candidate at ${formatLocation(copy)} (${copy.field}).`,
        };
      }
    }
    return state();
  }

  function view(): PickerView {
    if (currentState.ok) {
      return {
        title: "Belt correction",
        body: [
          el("h2", {}, "Belt is valid"),
          el("p", {}, cleanText(currentState.explanation)),
          el("p", {}, "No items were downloaded, saved, approved, or loaded."),
        ],
        announcement: "Belt is valid.",
      };
    }

    if (showingAll && lineNav) {
      const allProblemsView = lineNav.view();
      return {
        ...allProblemsView,
        body: [
          ...allProblemsView.body,
          actionForm(
            BELT_CORRECTION_BACK_ACTION,
            {},
            el("button", { type: "submit" }, "Back to correction"),
          ),
        ],
      };
    }

    if (currentState.status === "ambiguous") {
      const items = currentState.candidates.map((candidate, index) =>
        el(
          "li",
          {},
          renderProblemDetails(candidate),
          actionForm(
            BELT_CORRECTION_SELECT_ACTION,
            { index: String(index), field: candidate.field },
            el("button", { type: "submit" }, "Use this candidate"),
          ),
        ),
      );
      return {
        title: "Belt correction",
        body: [
          el("h2", {}, "Choose matching problem"),
          el("p", {}, cleanText(currentState.explanation)),
          el("ol", {}, ...items),
          actionForm(
            BELT_CORRECTION_ALL_ACTION,
            {},
            el("button", { type: "submit" }, "All problems"),
          ),
        ],
        announcement: cleanText(currentState.explanation),
      };
    }

    const current = currentState.current;
    if (!current) {
      return lineNav
        ? lineNav.view()
        : {
            title: "Belt correction",
            body: [el("h2", {}, "Belt is invalid")],
            announcement: "Belt is invalid.",
          };
    }

    const index = orderedProblems.findIndex((p) => sameProblem(p, current));
    const position = index === -1 ? 1 : index + 1;
    const total = orderedProblems.length;
    const navButtons: ViewNode[] = [];
    if (position > 1) {
      navButtons.push(
        actionForm(
          BELT_CORRECTION_PREVIOUS_ACTION,
          {},
          el("button", { type: "submit" }, "Previous problem"),
        ),
      );
    }
    if (position < total) {
      navButtons.push(
        actionForm(
          BELT_CORRECTION_NEXT_ACTION,
          {},
          el("button", { type: "submit" }, "Next problem"),
        ),
      );
    }

    return {
      title: "Belt correction",
      body: [
        el("h2", {}, "Belt is invalid"),
        el("p", {}, cleanText(currentState.explanation)),
        el("p", {}, `${position} of ${total} problems in source order`),
        renderProblemDetails(current),
        el("section", { "aria-label": "Problem navigation" }, ...navButtons),
        actionForm(
          BELT_CORRECTION_ALL_ACTION,
          {},
          el("button", { type: "submit" }, "All problems"),
        ),
        el("p", {}, "No items were downloaded, saved, approved, or loaded."),
      ],
      announcement: cleanText(currentState.explanation),
    };
  }

  function state(): BeltCorrectionLocationState {
    return {
      status: currentState.status,
      ok: currentState.ok,
      current: currentState.current
        ? copyLocatedProblem(currentState.current)
        : null,
      candidates: currentState.candidates.map(copyLocatedProblem),
      previous: currentState.previous
        ? copyLocatedProblem(currentState.previous)
        : null,
      problems: currentState.problems.map(copyLocatedProblem),
      tracking: currentState.tracking,
      explanation: currentState.explanation,
      documentWide: currentState.documentWide,
    };
  }

  return {
    state,
    update,
    handle,
    view,
    lineNavigation: () => lineNav,
  };
}
