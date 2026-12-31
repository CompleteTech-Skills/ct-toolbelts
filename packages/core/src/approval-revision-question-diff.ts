/** Pure read-only comparison of questions between two mixed-belt version transition grids. */

import type {
  ApprovalOperation,
  ApprovalOutcome,
  ApprovalScope,
  ApprovalSetting,
} from "./approval-decisions.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  type ApprovalVersionTransitionCell,
  type ApprovalVersionTransitionGrid,
  type ApprovalVersionTransitionRow,
} from "./approval-version-transition-grid.ts";

export type ApprovalRevisionMembershipChange =
  "added" | "removed" | "version-changed" | "version-unchanged";

export type ApprovalRevisionQuestionTransition =
  | "appeared"
  | "disappeared"
  | "stayed-question"
  | "stayed-clear"
  | "unavailable";

export type ApprovalRevisionQuestionCause =
  | "member-added"
  | "member-removed"
  | "version-changed"
  | "evidence-changed"
  | "column-unavailable"
  | "none";

export type ApprovalRevisionUnresolvedReason =
  "invalid-identity" | "ambiguous-identity";

export interface CompareApprovalRevisionQuestionsInput {
  readonly before: ApprovalVersionTransitionGrid;
  readonly after: ApprovalVersionTransitionGrid;
}

export interface ApprovalRevisionQuestionCellDiff {
  readonly setting: ApprovalSetting;
  readonly transition: ApprovalRevisionQuestionTransition;
  readonly cause: ApprovalRevisionQuestionCause;
  readonly beforeAvailable: boolean;
  readonly afterAvailable: boolean;
  readonly questionBefore: boolean | null;
  readonly questionAfter: boolean | null;
  readonly beforeOutcome: ApprovalOutcome | null;
  readonly afterOutcome: ApprovalOutcome | null;
  readonly beforeReason: string | null;
  readonly afterReason: string | null;
  readonly versionChanged: boolean;
  readonly outcomeChanged: boolean;
  readonly reasonChanged: boolean;
}

export interface ApprovalRevisionQuestionRowDiff {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly membershipChange: ApprovalRevisionMembershipChange;
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly versionChanged: boolean;
  readonly evidenceChanged: boolean;
  readonly settings: Readonly<
    Record<ApprovalSetting, ApprovalRevisionQuestionCellDiff>
  >;
}

export interface ApprovalRevisionUnresolvedRowSummary {
  readonly kind: string;
  readonly itemId: string | null;
  readonly name: string | null;
  readonly version: string | null;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
}

export interface ApprovalRevisionQuestionUnresolved {
  readonly reason: ApprovalRevisionUnresolvedReason;
  readonly rowKey: string | null;
  readonly kind: "skill" | "tool" | "unknown";
  readonly itemId: string | null;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly name: string | null;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly beforeRows: readonly ApprovalRevisionUnresolvedRowSummary[];
  readonly afterRows: readonly ApprovalRevisionUnresolvedRowSummary[];
}

export interface ApprovalRevisionQuestionCauseCount {
  readonly appeared: number;
  readonly disappeared: number;
}

export interface ApprovalRevisionQuestionSettingSummary {
  readonly setting: ApprovalSetting;
  readonly availableInBefore: boolean;
  readonly availableInAfter: boolean;
  readonly questionsBefore: number | null;
  readonly questionsAfter: number | null;
  readonly netQuestionChange: number | null;
  readonly appeared: readonly string[];
  readonly disappeared: readonly string[];
  readonly stayedQuestion: readonly string[];
  readonly stayedClear: readonly string[];
  readonly unavailable: readonly string[];
  readonly questionSetChanged: boolean;
  readonly swappedWithoutTotalChange: boolean;
  readonly counts: {
    readonly appeared: number;
    readonly disappeared: number;
    readonly stayedQuestion: number;
    readonly stayedClear: number;
    readonly unavailable: number;
  };
  readonly questionChangesByCause: {
    readonly memberAdded: ApprovalRevisionQuestionCauseCount;
    readonly memberRemoved: ApprovalRevisionQuestionCauseCount;
    readonly versionChanged: ApprovalRevisionQuestionCauseCount;
    readonly evidenceChanged: ApprovalRevisionQuestionCauseCount;
  };
}

export interface ApprovalRevisionQuestionDiff {
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly settings: readonly ApprovalSetting[];
  readonly rows: readonly ApprovalRevisionQuestionRowDiff[];
  readonly added: readonly ApprovalRevisionQuestionRowDiff[];
  readonly removed: readonly ApprovalRevisionQuestionRowDiff[];
  readonly versionChanged: readonly ApprovalRevisionQuestionRowDiff[];
  readonly evidenceChanged: readonly ApprovalRevisionQuestionRowDiff[];
  readonly unresolved: readonly ApprovalRevisionQuestionUnresolved[];
  readonly bySetting: Readonly<
    Record<ApprovalSetting, ApprovalRevisionQuestionSettingSummary>
  >;
  readonly summary: {
    readonly totalResolvedRows: number;
    readonly addedCount: number;
    readonly removedCount: number;
    readonly versionChangedCount: number;
    readonly evidenceChangedCount: number;
    readonly unresolvedCount: number;
    readonly anyQuestionChange: boolean;
    readonly anyUnavailable: boolean;
  };
}

const VALID_OPERATIONS: ReadonlySet<string> = new Set([
  "search",
  "download",
  "load",
  "unload",
]);

const VALID_SCOPES: ReadonlySet<string> = new Set([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

const VALID_OUTCOMES: ReadonlySet<string> = new Set([
  "allowed",
  "approval-required",
  "soft-warning",
  "paused",
  "unverified",
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function identityPart(value: unknown): value is string {
  return exactNonblank(value) && !value.includes("/");
}

function isValidOutcome(value: unknown): value is ApprovalOutcome {
  return typeof value === "string" && VALID_OUTCOMES.has(value);
}

function validateGrid(
  grid: unknown,
  label: "before" | "after",
): ApprovalVersionTransitionGrid {
  if (grid === null || typeof grid !== "object") {
    throw new TypeError(`The ${label} transition grid must be an object.`);
  }
  const candidate = grid as Record<string, unknown>;
  if (
    typeof candidate.operation !== "string" ||
    !VALID_OPERATIONS.has(candidate.operation)
  ) {
    throw new TypeError(
      `The ${label} transition grid has an invalid operation.`,
    );
  }
  if (
    typeof candidate.scope !== "string" ||
    !VALID_SCOPES.has(candidate.scope)
  ) {
    throw new TypeError(`The ${label} transition grid has an invalid scope.`);
  }
  if (!exactNonblank(candidate.scopeId)) {
    throw new TypeError(`The ${label} transition grid has an invalid scopeId.`);
  }
  if (!Array.isArray(candidate.rows)) {
    throw new TypeError(`The ${label} transition grid requires a rows array.`);
  }
  if (
    candidate.missingSettings !== undefined &&
    !Array.isArray(candidate.missingSettings)
  ) {
    throw new TypeError(
      `The ${label} transition grid has an invalid missingSettings array.`,
    );
  }
  return grid as ApprovalVersionTransitionGrid;
}

interface CanonicalRowIdentity {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
}

function resolveRowIdentity(row: unknown): CanonicalRowIdentity | null {
  if (row === null || typeof row !== "object") return null;
  const candidate = row as Record<string, unknown>;
  if (candidate.kind === "skill") {
    if (!exactNonblank(candidate.repo) || !exactNonblank(candidate.path)) {
      return null;
    }
    const name = typeof candidate.name === "string" ? candidate.name : "";
    return {
      kind: "skill",
      rowKey: `skill:${candidate.repo}\0${candidate.path}`,
      itemId: `${candidate.repo}/${candidate.path}`,
      name,
      repo: candidate.repo,
      path: candidate.path,
      server: null,
    };
  }
  if (candidate.kind === "tool") {
    if (!identityPart(candidate.server) || !identityPart(candidate.name)) {
      return null;
    }
    return {
      kind: "tool",
      rowKey: `tool:${candidate.server}\0${candidate.name}`,
      itemId: `${candidate.server}/${candidate.name}`,
      name: candidate.name,
      repo: null,
      path: null,
      server: candidate.server,
    };
  }
  return null;
}

function summarizeUnresolvedRow(
  row: unknown,
): ApprovalRevisionUnresolvedRowSummary {
  if (row === null || typeof row !== "object") {
    return Object.freeze({
      kind: "unknown",
      itemId: null,
      name: null,
      version: null,
      repo: null,
      path: null,
      server: null,
    });
  }
  const r = row as Record<string, unknown>;
  return Object.freeze({
    kind: typeof r.kind === "string" ? r.kind : "unknown",
    itemId: typeof r.itemId === "string" ? r.itemId : null,
    name: typeof r.name === "string" ? r.name : null,
    version: typeof r.version === "string" ? r.version : null,
    repo: typeof r.repo === "string" ? r.repo : null,
    path: typeof r.path === "string" ? r.path : null,
    server: typeof r.server === "string" ? r.server : null,
  });
}

interface IndexedGrid {
  readonly byKey: Map<
    string,
    Array<{
      readonly identity: CanonicalRowIdentity;
      readonly row: ApprovalVersionTransitionRow;
    }>
  >;
  readonly invalidRows: ApprovalVersionTransitionRow[];
  readonly missingSettings: ReadonlySet<ApprovalSetting>;
}

function indexGrid(grid: ApprovalVersionTransitionGrid): IndexedGrid {
  const byKey = new Map<
    string,
    Array<{
      readonly identity: CanonicalRowIdentity;
      readonly row: ApprovalVersionTransitionRow;
    }>
  >();
  const invalidRows: ApprovalVersionTransitionRow[] = [];
  for (const row of grid.rows) {
    const identity = resolveRowIdentity(row);
    if (identity === null) {
      invalidRows.push(row);
      continue;
    }
    const existing = byKey.get(identity.rowKey) ?? [];
    existing.push({ identity, row });
    byKey.set(identity.rowKey, existing);
  }
  const missingSettings = new Set<ApprovalSetting>(
    Array.isArray(grid.missingSettings) ? grid.missingSettings : [],
  );
  return { byKey, invalidRows, missingSettings };
}

function readAvailableCell(
  row: ApprovalVersionTransitionRow | undefined,
  setting: ApprovalSetting,
  missingSettings: ReadonlySet<ApprovalSetting>,
): ApprovalVersionTransitionCell | null {
  if (row === undefined || missingSettings.has(setting)) {
    return null;
  }
  const cells = row.cells as Record<string, unknown> | undefined;
  if (!cells || typeof cells !== "object" || !Object.hasOwn(cells, setting)) {
    return null;
  }
  const cell = cells[setting] as Partial<ApprovalVersionTransitionCell> | null;
  if (!cell || typeof cell !== "object" || cell.present !== true) {
    return null;
  }
  if (
    !isValidOutcome(cell.outcome) ||
    typeof cell.requiresHumanApproval !== "boolean" ||
    typeof cell.reason !== "string"
  ) {
    return null;
  }
  return cell as ApprovalVersionTransitionCell;
}

function diffCell(
  setting: ApprovalSetting,
  membershipChange: ApprovalRevisionMembershipChange,
  beforeRow: ApprovalVersionTransitionRow | undefined,
  afterRow: ApprovalVersionTransitionRow | undefined,
  beforeMissing: ReadonlySet<ApprovalSetting>,
  afterMissing: ReadonlySet<ApprovalSetting>,
): ApprovalRevisionQuestionCellDiff {
  const beforeCell = readAvailableCell(beforeRow, setting, beforeMissing);
  const afterCell = readAvailableCell(afterRow, setting, afterMissing);

  const versionChanged =
    beforeRow !== undefined &&
    afterRow !== undefined &&
    beforeRow.version !== afterRow.version;

  if (membershipChange === "added") {
    if (afterCell === null) {
      return Object.freeze({
        setting,
        transition: "unavailable",
        cause: "column-unavailable",
        beforeAvailable: false,
        afterAvailable: false,
        questionBefore: null,
        questionAfter: null,
        beforeOutcome: null,
        afterOutcome: null,
        beforeReason: null,
        afterReason: null,
        versionChanged: false,
        outcomeChanged: false,
        reasonChanged: false,
      });
    }
    const qAfter = afterCell.requiresHumanApproval;
    return Object.freeze({
      setting,
      transition: qAfter ? "appeared" : "stayed-clear",
      cause: "member-added",
      beforeAvailable: false,
      afterAvailable: true,
      questionBefore: null,
      questionAfter: qAfter,
      beforeOutcome: null,
      afterOutcome: afterCell.outcome,
      beforeReason: null,
      afterReason: afterCell.reason,
      versionChanged: false,
      outcomeChanged: false,
      reasonChanged: false,
    });
  }

  if (membershipChange === "removed") {
    if (beforeCell === null) {
      return Object.freeze({
        setting,
        transition: "unavailable",
        cause: "column-unavailable",
        beforeAvailable: false,
        afterAvailable: false,
        questionBefore: null,
        questionAfter: null,
        beforeOutcome: null,
        afterOutcome: null,
        beforeReason: null,
        afterReason: null,
        versionChanged: false,
        outcomeChanged: false,
        reasonChanged: false,
      });
    }
    const qBefore = beforeCell.requiresHumanApproval;
    return Object.freeze({
      setting,
      transition: qBefore ? "disappeared" : "stayed-clear",
      cause: "member-removed",
      beforeAvailable: true,
      afterAvailable: false,
      questionBefore: qBefore,
      questionAfter: null,
      beforeOutcome: beforeCell.outcome,
      afterOutcome: null,
      beforeReason: beforeCell.reason,
      afterReason: null,
      versionChanged: false,
      outcomeChanged: false,
      reasonChanged: false,
    });
  }

  if (beforeCell === null || afterCell === null) {
    return Object.freeze({
      setting,
      transition: "unavailable",
      cause: "column-unavailable",
      beforeAvailable: beforeCell !== null,
      afterAvailable: afterCell !== null,
      questionBefore: beforeCell ? beforeCell.requiresHumanApproval : null,
      questionAfter: afterCell ? afterCell.requiresHumanApproval : null,
      beforeOutcome: beforeCell ? beforeCell.outcome : null,
      afterOutcome: afterCell ? afterCell.outcome : null,
      beforeReason: beforeCell ? beforeCell.reason : null,
      afterReason: afterCell ? afterCell.reason : null,
      versionChanged,
      outcomeChanged: false,
      reasonChanged: false,
    });
  }

  const qBefore = beforeCell.requiresHumanApproval;
  const qAfter = afterCell.requiresHumanApproval;
  const outcomeChanged = beforeCell.outcome !== afterCell.outcome;
  const reasonChanged = beforeCell.reason !== afterCell.reason;

  let transition: ApprovalRevisionQuestionTransition;
  if (!qBefore && qAfter) {
    transition = "appeared";
  } else if (qBefore && !qAfter) {
    transition = "disappeared";
  } else if (qBefore && qAfter) {
    transition = "stayed-question";
  } else {
    transition = "stayed-clear";
  }

  let cause: ApprovalRevisionQuestionCause;
  if (versionChanged) {
    cause = "version-changed";
  } else if (qBefore !== qAfter || outcomeChanged || reasonChanged) {
    cause = "evidence-changed";
  } else {
    cause = "none";
  }

  return Object.freeze({
    setting,
    transition,
    cause,
    beforeAvailable: true,
    afterAvailable: true,
    questionBefore: qBefore,
    questionAfter: qAfter,
    beforeOutcome: beforeCell.outcome,
    afterOutcome: afterCell.outcome,
    beforeReason: beforeCell.reason,
    afterReason: afterCell.reason,
    versionChanged,
    outcomeChanged,
    reasonChanged,
  });
}

function emptyCauseCount(): { appeared: number; disappeared: number } {
  return { appeared: 0, disappeared: 0 };
}

function recordCauseCount(
  buckets: {
    memberAdded: { appeared: number; disappeared: number };
    memberRemoved: { appeared: number; disappeared: number };
    versionChanged: { appeared: number; disappeared: number };
    evidenceChanged: { appeared: number; disappeared: number };
  },
  cause: ApprovalRevisionQuestionCause,
  transition: ApprovalRevisionQuestionTransition,
): void {
  if (transition !== "appeared" && transition !== "disappeared") return;
  if (cause === "member-added") {
    buckets.memberAdded[transition] += 1;
  } else if (cause === "member-removed") {
    buckets.memberRemoved[transition] += 1;
  } else if (cause === "version-changed") {
    buckets.versionChanged[transition] += 1;
  } else if (cause === "evidence-changed") {
    buckets.evidenceChanged[transition] += 1;
  }
}

/**
 * Compare two mixed-belt version transition grids for the same operation, scope,
 * and scopeId. Reports which questions appear or disappear per setting, keeps
 * additions, removals, version changes and evidence-only changes separate, and
 * treats missing columns as unavailable and ambiguous identities as unresolved.
 * Pure and read-only: never creates evidence, authorizes actions, or mutates inputs.
 */
export function compareApprovalRevisionQuestions(
  input: CompareApprovalRevisionQuestionsInput,
): ApprovalRevisionQuestionDiff {
  if (input === null || typeof input !== "object") {
    throw new TypeError("Input with before and after grids is required.");
  }
  const before = validateGrid(input.before, "before");
  const after = validateGrid(input.after, "after");

  if (before.operation !== after.operation) {
    throw new RangeError(
      `Cannot compare grids across different operations: "${before.operation}" vs "${after.operation}".`,
    );
  }
  if (before.scope !== after.scope || before.scopeId !== after.scopeId) {
    throw new RangeError(
      `Cannot compare grids across different scopes: "${before.scope}:${before.scopeId}" vs "${after.scope}:${after.scopeId}".`,
    );
  }

  const indexedBefore = indexGrid(before);
  const indexedAfter = indexGrid(after);

  const unresolved: ApprovalRevisionQuestionUnresolved[] = [];

  for (const row of indexedBefore.invalidRows) {
    const summary = summarizeUnresolvedRow(row);
    unresolved.push(
      Object.freeze({
        reason: "invalid-identity",
        rowKey: null,
        kind:
          summary.kind === "skill" || summary.kind === "tool"
            ? summary.kind
            : "unknown",
        itemId: summary.itemId,
        repo: summary.repo,
        path: summary.path,
        server: summary.server,
        name: summary.name,
        beforeCount: 1,
        afterCount: 0,
        beforeRows: Object.freeze([summary]),
        afterRows: Object.freeze([]),
      }),
    );
  }

  for (const row of indexedAfter.invalidRows) {
    const summary = summarizeUnresolvedRow(row);
    unresolved.push(
      Object.freeze({
        reason: "invalid-identity",
        rowKey: null,
        kind:
          summary.kind === "skill" || summary.kind === "tool"
            ? summary.kind
            : "unknown",
        itemId: summary.itemId,
        repo: summary.repo,
        path: summary.path,
        server: summary.server,
        name: summary.name,
        beforeCount: 0,
        afterCount: 1,
        beforeRows: Object.freeze([]),
        afterRows: Object.freeze([summary]),
      }),
    );
  }

  const allKeys = Array.from(
    new Set([...indexedBefore.byKey.keys(), ...indexedAfter.byKey.keys()]),
  ).sort(compareText);

  const rows: ApprovalRevisionQuestionRowDiff[] = [];
  const added: ApprovalRevisionQuestionRowDiff[] = [];
  const removed: ApprovalRevisionQuestionRowDiff[] = [];
  const versionChanged: ApprovalRevisionQuestionRowDiff[] = [];
  const evidenceChanged: ApprovalRevisionQuestionRowDiff[] = [];

  for (const rowKey of allKeys) {
    const beforeMatches = indexedBefore.byKey.get(rowKey) ?? [];
    const afterMatches = indexedAfter.byKey.get(rowKey) ?? [];

    if (beforeMatches.length > 1 || afterMatches.length > 1) {
      const sampleIdentity = (afterMatches[0] ?? beforeMatches[0])!.identity;
      unresolved.push(
        Object.freeze({
          reason: "ambiguous-identity",
          rowKey,
          kind: sampleIdentity.kind,
          itemId: sampleIdentity.itemId,
          repo: sampleIdentity.repo,
          path: sampleIdentity.path,
          server: sampleIdentity.server,
          name: sampleIdentity.name,
          beforeCount: beforeMatches.length,
          afterCount: afterMatches.length,
          beforeRows: Object.freeze(
            beforeMatches.map((entry) => summarizeUnresolvedRow(entry.row)),
          ),
          afterRows: Object.freeze(
            afterMatches.map((entry) => summarizeUnresolvedRow(entry.row)),
          ),
        }),
      );
      continue;
    }

    const beforeEntry = beforeMatches[0];
    const afterEntry = afterMatches[0];
    const identity = (afterEntry ?? beforeEntry)!.identity;

    let membershipChange: ApprovalRevisionMembershipChange;
    if (beforeEntry === undefined) {
      membershipChange = "added";
    } else if (afterEntry === undefined) {
      membershipChange = "removed";
    } else if (beforeEntry.row.version !== afterEntry.row.version) {
      membershipChange = "version-changed";
    } else {
      membershipChange = "version-unchanged";
    }

    const settingsRecord = {} as Record<
      ApprovalSetting,
      ApprovalRevisionQuestionCellDiff
    >;
    let rowEvidenceChanged = false;
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const cellDiff = diffCell(
        setting,
        membershipChange,
        beforeEntry?.row,
        afterEntry?.row,
        indexedBefore.missingSettings,
        indexedAfter.missingSettings,
      );
      settingsRecord[setting] = cellDiff;
      if (cellDiff.cause === "evidence-changed") {
        rowEvidenceChanged = true;
      }
    }

    const rowDiff: ApprovalRevisionQuestionRowDiff = Object.freeze({
      kind: identity.kind,
      rowKey: identity.rowKey,
      itemId: identity.itemId,
      name: identity.name,
      repo: identity.repo,
      path: identity.path,
      server: identity.server,
      membershipChange,
      beforeVersion: beforeEntry ? beforeEntry.row.version : null,
      afterVersion: afterEntry ? afterEntry.row.version : null,
      versionChanged: membershipChange === "version-changed",
      evidenceChanged: rowEvidenceChanged,
      settings: Object.freeze(settingsRecord),
    });

    rows.push(rowDiff);
    if (membershipChange === "added") {
      added.push(rowDiff);
    } else if (membershipChange === "removed") {
      removed.push(rowDiff);
    } else if (membershipChange === "version-changed") {
      versionChanged.push(rowDiff);
    } else if (rowEvidenceChanged) {
      evidenceChanged.push(rowDiff);
    }
  }

  const bySetting = {} as Record<
    ApprovalSetting,
    ApprovalRevisionQuestionSettingSummary
  >;
  let anyQuestionChange = false;
  let anyUnavailable = false;

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const availableInBefore = !indexedBefore.missingSettings.has(setting);
    const availableInAfter = !indexedAfter.missingSettings.has(setting);

    let questionsBefore = availableInBefore ? 0 : null;
    let questionsAfter = availableInAfter ? 0 : null;
    const appeared: string[] = [];
    const disappeared: string[] = [];
    const stayedQuestion: string[] = [];
    const stayedClear: string[] = [];
    const unavailable: string[] = [];
    const byCause = {
      memberAdded: emptyCauseCount(),
      memberRemoved: emptyCauseCount(),
      versionChanged: emptyCauseCount(),
      evidenceChanged: emptyCauseCount(),
    };

    for (const row of rows) {
      const cell = row.settings[setting];
      if (questionsBefore !== null && cell.questionBefore === true) {
        questionsBefore += 1;
      }
      if (questionsAfter !== null && cell.questionAfter === true) {
        questionsAfter += 1;
      }
      if (cell.transition === "appeared") {
        appeared.push(row.rowKey);
      } else if (cell.transition === "disappeared") {
        disappeared.push(row.rowKey);
      } else if (cell.transition === "stayed-question") {
        stayedQuestion.push(row.rowKey);
      } else if (cell.transition === "stayed-clear") {
        stayedClear.push(row.rowKey);
      } else {
        unavailable.push(row.rowKey);
      }
      recordCauseCount(byCause, cell.cause, cell.transition);
    }

    const netQuestionChange =
      questionsBefore !== null && questionsAfter !== null
        ? questionsAfter - questionsBefore
        : null;
    const questionSetChanged = appeared.length > 0 || disappeared.length > 0;
    const swappedWithoutTotalChange =
      netQuestionChange === 0 && appeared.length > 0 && disappeared.length > 0;

    if (questionSetChanged) anyQuestionChange = true;
    if (!availableInBefore || !availableInAfter || unavailable.length > 0) {
      anyUnavailable = true;
    }

    bySetting[setting] = Object.freeze({
      setting,
      availableInBefore,
      availableInAfter,
      questionsBefore,
      questionsAfter,
      netQuestionChange,
      appeared: Object.freeze(appeared),
      disappeared: Object.freeze(disappeared),
      stayedQuestion: Object.freeze(stayedQuestion),
      stayedClear: Object.freeze(stayedClear),
      unavailable: Object.freeze(unavailable),
      questionSetChanged,
      swappedWithoutTotalChange,
      counts: Object.freeze({
        appeared: appeared.length,
        disappeared: disappeared.length,
        stayedQuestion: stayedQuestion.length,
        stayedClear: stayedClear.length,
        unavailable: unavailable.length,
      }),
      questionChangesByCause: Object.freeze({
        memberAdded: Object.freeze(byCause.memberAdded),
        memberRemoved: Object.freeze(byCause.memberRemoved),
        versionChanged: Object.freeze(byCause.versionChanged),
        evidenceChanged: Object.freeze(byCause.evidenceChanged),
      }),
    });
  }

  return Object.freeze({
    operation: before.operation,
    scope: before.scope,
    scopeId: before.scopeId,
    settings: APPROVAL_TRANSITION_SETTINGS,
    rows: Object.freeze(rows),
    added: Object.freeze(added),
    removed: Object.freeze(removed),
    versionChanged: Object.freeze(versionChanged),
    evidenceChanged: Object.freeze(evidenceChanged),
    unresolved: Object.freeze(unresolved),
    bySetting: Object.freeze(bySetting),
    summary: Object.freeze({
      totalResolvedRows: rows.length,
      addedCount: added.length,
      removedCount: removed.length,
      versionChangedCount: versionChanged.length,
      evidenceChangedCount: evidenceChanged.length,
      unresolvedCount: unresolved.length,
      anyQuestionChange,
      anyUnavailable,
    }),
  });
}
