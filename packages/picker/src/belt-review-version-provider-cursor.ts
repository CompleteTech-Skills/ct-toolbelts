/**
 * Read-only cursor composing belt-review-provider-navigation and
 * belt-review-version-navigation over existing belt review rows.
 *
 * Lets a reviewer switch from browsing provider groups to browsing versions of
 * the focused item and back without losing the focused question identity
 * (including its operation), even when provider ordering changes. Explains when
 * the exact question disappears and returns to the surviving group without
 * transferring any answer. Never makes approval decisions or changes
 * permissions.
 */

import { createHash } from "node:crypto";
import {
  providerDisplayLabels,
  providerGroupKey,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  createBeltReviewProviderNavigation,
  type BeltReviewProviderNavigation,
  type BeltReviewProviderNavigationState,
} from "./belt-review-provider-navigation.ts";
import {
  createBeltReviewVersionNavigation,
  navigateBeltReviewVersionEntry,
  type BeltReviewVersionEntry,
  type BeltReviewVersionNavigation,
} from "./belt-review-version-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
};

export const BELT_REVIEW_CURSOR_QUESTION_FOCUS_ACTION =
  "belt-review-cursor-question-focus";
export const BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION =
  "belt-review-cursor-question-previous";
export const BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION =
  "belt-review-cursor-question-next";
export const BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION =
  "belt-review-cursor-open-versions";
export const BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION =
  "belt-review-cursor-return-providers";
export const BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION =
  "belt-review-cursor-version-focus";
export const BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION =
  "belt-review-cursor-version-previous";
export const BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION =
  "belt-review-cursor-version-next";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type BeltReviewOperation = "download" | "load";

export type BeltReviewCursorMode = "providers" | "versions";

export type BeltReviewRowStatus =
  "needs-approval" | "already-answered" | "paused" | "unverified";

export type BeltReviewQuestionDisappearanceReason =
  | "already-answered"
  | "blocked"
  | "version-removed"
  | "operation-removed"
  | "provider-changed"
  | "item-removed";

export type BeltReviewRowInput = {
  /** Existing review row (e.g., from beltReviewRequest or ApprovalRequest.items). */
  readonly item: ApprovalItem;
  /** Approval operation this review row belongs to. */
  readonly operation: BeltReviewOperation;
  /**
   * Optional canonical provider identifier when two distinct providers share a
   * display name in `item.provider`. Defaults to `item.provider`.
   */
  readonly providerId?: string | null;
  /**
   * Optional display name shown for the provider. Defaults to `item.provider`
   * (or the unknown-provider fallback label when null).
   */
  readonly providerDisplayName?: string | null;
  /**
   * Optional logical item identifier grouping multiple version rows of the same
   * item when `item.origin` is absent or custom grouping is desired.
   */
  readonly subjectId?: string;
  /**
   * Optional read-only indicator of an existing draft/prior answer for this
   * exact question, used only to report that no answer was transferred when the
   * exact question disappears. Never applied or persisted.
   */
  readonly existingAnswer?: string | null;
};

export type BeltReviewCursorRequest = {
  readonly requestId: string;
  readonly belt: string;
  readonly rows: readonly BeltReviewRowInput[];
  /**
   * Optional explicit provider ordering by canonical provider identifier
   * (`providerId` when supplied, otherwise `item.provider`).
   */
  readonly providerOrder?: readonly (string | null)[];
};

export type BeltReviewQuestionIdentity = {
  readonly key: string;
  readonly operation: BeltReviewOperation;
  readonly providerKey: string;
  readonly itemId: string;
  readonly subjectKey: string;
  readonly version: string;
};

export type BeltReviewCursorRow = {
  readonly identity: BeltReviewQuestionIdentity;
  readonly projectedRowId: string;
  readonly questionTargetId: string;
  readonly versionEntryKey: string;
  readonly versionTargetId: string;
  readonly operation: BeltReviewOperation;
  readonly operationLabel: "Download" | "Load";
  readonly provider: string | null;
  readonly providerKey: string;
  readonly providerDisplayName: string;
  readonly providerLabel: string;
  readonly scope: string;
  readonly status: BeltReviewRowStatus;
  readonly pending: boolean;
  readonly existingAnswer: string | null;
  readonly item: ApprovalItem;
};

export type BeltReviewCursorProviderGroup = {
  readonly key: string;
  readonly targetId: string;
  readonly provider: string | null;
  readonly displayName: string;
  readonly label: string;
  readonly pendingCount: number;
  readonly downloadPendingCount: number;
  readonly loadPendingCount: number;
  readonly alreadyAnsweredCount: number;
  readonly blockedCount: number;
  readonly questions: readonly BeltReviewCursorRow[];
};

export type BeltReviewCursorVersionItem = {
  readonly entry: BeltReviewVersionEntry;
  readonly row: BeltReviewCursorRow;
  readonly isFocusedQuestion: boolean;
  readonly isInspected: boolean;
};

export type BeltReviewOperationCounts = {
  readonly total: number;
  readonly download: number;
  readonly load: number;
};

export type BeltReviewCursorProgress = {
  readonly totalRows: number;
  readonly pendingQuestions: number;
  readonly pendingByOperation: BeltReviewOperationCounts;
  readonly alreadyAnswered: number;
  readonly blocked: number;
  readonly providerCount: number;
  readonly focusedProviderIndex: number;
  readonly focusedProviderPosition: number;
  readonly focusedProviderPending: number;
  readonly focusedProviderQuestionIndex: number;
  readonly focusedProviderQuestionPosition: number;
  readonly focusedQuestionIndex: number;
  readonly focusedQuestionPosition: number;
  readonly focusedItemVersionCount: number;
  readonly focusedItemPendingVersionCount: number;
  readonly focusedItemAlreadyAnsweredVersionCount: number;
  readonly focusedVersionIndex: number;
  readonly focusedVersionPosition: number;
};

export type BeltReviewCursorTransitionNotice =
  | {
      readonly kind: "question-disappeared";
      readonly reason: BeltReviewQuestionDisappearanceReason;
      readonly previousQuestion: BeltReviewQuestionIdentity;
      readonly previousName: string;
      readonly previousProviderLabel: string;
      readonly previousAnswerPresent: boolean;
      readonly answerTransferred: false;
      readonly survivingGroupKey: string | null;
      readonly survivingGroupLabel: string | null;
      readonly newFocusedQuestion: BeltReviewQuestionIdentity | null;
      readonly message: string;
    }
  | {
      readonly kind: "inspected-version-disappeared";
      readonly previousVersion: string;
      readonly focusedQuestion: BeltReviewQuestionIdentity;
      readonly answerTransferred: false;
      readonly message: string;
    }
  | {
      readonly kind: "action-refused";
      readonly reason:
        | "stale-request"
        | "stale-version"
        | "unknown-target"
        | "unsupported-action";
      readonly answerTransferred: false;
      readonly message: string;
    };

export type BeltReviewCursorState = {
  readonly requestId: string;
  readonly belt: string;
  readonly readOnly: true;
  readonly permissionsChanged: false;
  readonly mode: BeltReviewCursorMode;
  readonly providerGroups: readonly BeltReviewCursorProviderGroup[];
  readonly focusedProviderKey: string | null;
  readonly focusedProviderIndex: number;
  readonly focusedProviderTargetId: string | null;
  readonly focusedQuestion: BeltReviewCursorRow | null;
  readonly focusedQuestionKey: string | null;
  readonly focusedItemVersions: readonly BeltReviewCursorVersionItem[];
  readonly inspectedVersion: BeltReviewCursorRow | null;
  readonly inspectedVersionEntryKey: string | null;
  readonly otherOperationQuestionsForFocusedItem: readonly BeltReviewCursorRow[];
  readonly progress: BeltReviewCursorProgress;
  readonly notice: BeltReviewCursorTransitionNotice | null;
  readonly providerNavigation: BeltReviewProviderNavigationState;
  readonly versionNavigation: BeltReviewVersionNavigation;
};

export type BeltReviewVersionProviderCursor = {
  state(): BeltReviewCursorState;
  view(): PickerView;
  handle(values: ActionValues): PickerView;
  refresh(nextRequest: BeltReviewCursorRequest): PickerView;
};

type CompiledSnapshot = {
  readonly requestId: string;
  readonly belt: string;
  readonly allRows: readonly BeltReviewCursorRow[];
  readonly rowByIdentityKey: ReadonlyMap<string, BeltReviewCursorRow>;
  readonly rowByProjectedId: ReadonlyMap<string, BeltReviewCursorRow>;
  readonly rowByQuestionTargetId: ReadonlyMap<string, BeltReviewCursorRow>;
  readonly rowByVersionEntryKey: ReadonlyMap<string, BeltReviewCursorRow>;
  readonly rowByVersionTargetId: ReadonlyMap<string, BeltReviewCursorRow>;
  readonly pendingRows: readonly BeltReviewCursorRow[];
  readonly pendingIndexByKey: ReadonlyMap<string, number>;
  readonly providerGroups: readonly BeltReviewCursorProviderGroup[];
  readonly groupByKey: ReadonlyMap<string, BeltReviewCursorProviderGroup>;
  readonly groupIndexByKey: ReadonlyMap<string, number>;
  readonly versionNavigation: BeltReviewVersionNavigation;
  readonly projectedRequest: ApprovalRequest;
  readonly totalRows: number;
  readonly pendingQuestions: number;
  readonly downloadPending: number;
  readonly loadPending: number;
  readonly alreadyAnswered: number;
  readonly blocked: number;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function nonEmptyString(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) && entry.length === 1 ? (entry[0] ?? null) : null;
}

function isValidOperation(value: unknown): value is BeltReviewOperation {
  return value === "download" || value === "load";
}

function operationLabel(operation: BeltReviewOperation): "Download" | "Load" {
  return operation === "download" ? "Download" : "Load";
}

function operationRank(operation: BeltReviewOperation): number {
  return operation === "download" ? 0 : 1;
}

function rowStatus(item: ApprovalItem): BeltReviewRowStatus {
  switch (item.decision.outcome) {
    case "approval-required":
      return "needs-approval";
    case "allowed":
    case "soft-warning":
      return "already-answered";
    case "paused":
      return "paused";
    case "unverified":
      return "unverified";
  }
}

function statusLabel(status: BeltReviewRowStatus): string {
  switch (status) {
    case "needs-approval":
      return "Needs approval";
    case "already-answered":
      return "Already answered";
    case "paused":
      return "Paused";
    case "unverified":
      return "Unverified";
  }
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function cloneItem(item: ApprovalItem): ApprovalItem {
  return Object.freeze({
    id: item.id,
    kind: item.kind,
    name: item.name,
    version: item.version,
    provider: item.provider,
    trust: item.trust,
    flags: Object.freeze([...item.flags]),
    decision: Object.freeze({ ...item.decision }),
    ...(item.origin === undefined
      ? {}
      : { origin: Object.freeze({ ...item.origin }) }),
  });
}

function uniqueTargetId(
  prefix: string,
  material: string,
  used: Set<string>,
): string {
  const digest = createHash("sha256")
    .update(material, "utf8")
    .digest("hex")
    .slice(0, 16);
  const base = `${prefix}-${digest}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function deriveSubjectKey(
  item: ApprovalItem,
  explicitSubjectId?: string,
): string {
  const custom = nonEmptyString(explicitSubjectId);
  if (custom !== null) {
    return JSON.stringify(["subject", custom]);
  }
  if (
    item.kind === "skill" &&
    item.origin?.kind === "skill" &&
    nonEmptyString(item.origin.repo) !== null &&
    nonEmptyString(item.origin.path) !== null
  ) {
    return JSON.stringify(["skill", item.origin.repo, item.origin.path]);
  }
  if (
    item.kind === "tool" &&
    item.origin?.kind === "tool" &&
    nonEmptyString(item.origin.server) !== null
  ) {
    return JSON.stringify(["tool", item.origin.server, item.name]);
  }
  return JSON.stringify(["id", item.kind, item.id]);
}

/** Build the canonical identity for one belt review question, including its operation. */
export function beltReviewQuestionIdentity(input: {
  readonly operation: BeltReviewOperation;
  readonly provider: string | null;
  readonly itemId: string;
  readonly version: string;
  readonly subjectKey?: string;
}): BeltReviewQuestionIdentity {
  if (!isValidOperation(input.operation)) {
    throw new TypeError("Approval operation must be download or load");
  }
  const providerKey = providerGroupKey(input.provider);
  const subjectKey =
    nonEmptyString(input.subjectKey) ?? JSON.stringify(["id", input.itemId]);
  const key = JSON.stringify([
    input.operation,
    providerKey,
    input.itemId,
    input.version,
  ]);
  return Object.freeze({
    key,
    operation: input.operation,
    providerKey,
    itemId: input.itemId,
    subjectKey,
    version: input.version,
  });
}

/**
 * Combine separate download and load ApprovalRequests (such as those created by
 * beltReviewRequest) into a single cursor snapshot request.
 */
export function beltReviewCursorRequestFromOperationRequests(options: {
  readonly requestId: string;
  readonly belt: string;
  readonly download?: ApprovalRequest | null;
  readonly load?: ApprovalRequest | null;
  readonly providerOrder?: readonly (string | null)[];
}): BeltReviewCursorRequest {
  const rows: BeltReviewRowInput[] = [];
  if (options.download !== undefined && options.download !== null) {
    for (const item of options.download.items) {
      rows.push({ item, operation: "download" });
    }
  }
  if (options.load !== undefined && options.load !== null) {
    for (const item of options.load.items) {
      rows.push({ item, operation: "load" });
    }
  }
  return {
    requestId: options.requestId,
    belt: options.belt,
    rows,
    ...(options.providerOrder === undefined
      ? {}
      : { providerOrder: options.providerOrder }),
  };
}

function buildProviderLabels(
  entries: ReadonlyArray<{
    readonly providerKey: string;
    readonly canonicalProvider: string | null;
    readonly rawDisplayName: string;
  }>,
): {
  readonly displayNames: ReadonlyMap<string, string>;
  readonly labels: ReadonlyMap<string, string>;
} {
  const uniqueProviders = new Map<
    string,
    { canonicalProvider: string | null; rawDisplayName: string }
  >();
  for (const entry of entries) {
    const existing = uniqueProviders.get(entry.providerKey);
    if (existing === undefined) {
      uniqueProviders.set(entry.providerKey, {
        canonicalProvider: entry.canonicalProvider,
        rawDisplayName: entry.rawDisplayName,
      });
    } else if (existing.rawDisplayName !== entry.rawDisplayName) {
      throw new TypeError(
        "Rows for the same provider key must share one provider display name",
      );
    }
  }

  const baseLabels = providerDisplayLabels(
    [...uniqueProviders.values()].map((entry) => ({
      provider: entry.canonicalProvider,
    })),
  );

  const displayNameCounts = new Map<string, number>();
  for (const entry of uniqueProviders.values()) {
    displayNameCounts.set(
      entry.rawDisplayName,
      (displayNameCounts.get(entry.rawDisplayName) ?? 0) + 1,
    );
  }

  const reserved = new Set<string>(
    [...uniqueProviders.values()].map((entry) => entry.rawDisplayName),
  );
  function uniqueGenerated(candidate: string): string {
    if (!reserved.has(candidate)) {
      reserved.add(candidate);
      return candidate;
    }
    let suffix = 2;
    while (reserved.has(`${candidate} ${suffix}`)) {
      suffix += 1;
    }
    const label = `${candidate} ${suffix}`;
    reserved.add(label);
    return label;
  }

  const displayNames = new Map<string, string>();
  const labels = new Map<string, string>();
  const orderedKeys = [...uniqueProviders.keys()].sort(compareCodeUnits);

  for (const key of orderedKeys) {
    const entry = uniqueProviders.get(key)!;
    displayNames.set(key, entry.rawDisplayName);
    const collided = (displayNameCounts.get(entry.rawDisplayName) ?? 0) > 1;
    if (!collided) {
      labels.set(key, entry.rawDisplayName);
      continue;
    }
    const baseline = baseLabels.get(key);
    if (
      entry.rawDisplayName === FALLBACK_PROVIDER_LABEL &&
      baseline !== undefined &&
      baseline !== FALLBACK_PROVIDER_LABEL &&
      (entry.canonicalProvider === null ||
        entry.canonicalProvider === FALLBACK_PROVIDER_LABEL)
    ) {
      labels.set(key, uniqueGenerated(baseline));
      continue;
    }
    const qualifier =
      entry.canonicalProvider === null
        ? "unknown publisher"
        : entry.canonicalProvider !== entry.rawDisplayName
          ? entry.canonicalProvider
          : "named provider";
    labels.set(key, uniqueGenerated(`${entry.rawDisplayName} (${qualifier})`));
  }

  return { displayNames, labels };
}

function compareQuestions(
  left: BeltReviewCursorRow,
  right: BeltReviewCursorRow,
): number {
  return (
    compareCodeUnits(left.item.name, right.item.name) ||
    operationRank(left.operation) - operationRank(right.operation) ||
    compareCodeUnits(left.item.version, right.item.version) ||
    compareCodeUnits(left.item.id, right.item.id)
  );
}

function compileSnapshot(
  request: BeltReviewCursorRequest,
  existingProviderNav: BeltReviewProviderNavigation | null,
): {
  readonly snapshot: CompiledSnapshot;
  readonly providerNav: BeltReviewProviderNavigation;
} {
  if (nonEmptyString(request.requestId) === null) {
    throw new TypeError("Review requestId must be a non-empty string");
  }
  if (nonEmptyString(request.belt) === null) {
    throw new TypeError("Review belt name must be a non-empty string");
  }

  const normalizedInputs: Array<{
    readonly item: ApprovalItem;
    readonly operation: BeltReviewOperation;
    readonly canonicalProvider: string | null;
    readonly providerKey: string;
    readonly rawDisplayName: string;
    readonly identity: BeltReviewQuestionIdentity;
    readonly existingAnswer: string | null;
  }> = [];

  const seenIdentityKeys = new Set<string>();
  for (const rowInput of request.rows) {
    if (!isValidOperation(rowInput.operation)) {
      throw new TypeError("Review row operation must be download or load");
    }
    const cloned = cloneItem(rowInput.item);
    const canonicalProvider =
      rowInput.providerId !== undefined ? rowInput.providerId : cloned.provider;
    const providerKey = providerGroupKey(canonicalProvider);
    const rawDisplayName =
      nonEmptyString(rowInput.providerDisplayName) ??
      nonEmptyString(cloned.provider) ??
      FALLBACK_PROVIDER_LABEL;
    const subjectKey = deriveSubjectKey(cloned, rowInput.subjectId);
    const identity = beltReviewQuestionIdentity({
      operation: rowInput.operation,
      provider: canonicalProvider,
      itemId: cloned.id,
      version: cloned.version,
      subjectKey,
    });
    if (seenIdentityKeys.has(identity.key)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seenIdentityKeys.add(identity.key);
    normalizedInputs.push({
      item: cloned,
      operation: rowInput.operation,
      canonicalProvider,
      providerKey,
      rawDisplayName,
      identity,
      existingAnswer: nonEmptyString(rowInput.existingAnswer),
    });
  }

  const { displayNames, labels } = buildProviderLabels(normalizedInputs);

  const projectedRequest: ApprovalRequest = Object.freeze({
    requestId: request.requestId,
    belt: request.belt,
    items: Object.freeze(
      normalizedInputs.map((entry) =>
        Object.freeze({
          ...entry.item,
          id: entry.identity.key,
          provider: entry.canonicalProvider,
        }),
      ),
    ),
  });

  // Compose both existing navigations over the normalized review rows.
  const versionNavigation = createBeltReviewVersionNavigation(projectedRequest);
  const providerNav =
    existingProviderNav === null
      ? createBeltReviewProviderNavigation(projectedRequest)
      : (() => {
          existingProviderNav.refresh(projectedRequest);
          return existingProviderNav;
        })();

  const entryByProjectedId = new Map<string, BeltReviewVersionEntry>();
  for (const entry of versionNavigation.entries) {
    entryByProjectedId.set(entry.targetId, entry);
  }

  const usedQuestionTargetIds = new Set<string>();
  const usedVersionTargetIds = new Set<string>();
  const allRows: BeltReviewCursorRow[] = [];
  const rowByIdentityKey = new Map<string, BeltReviewCursorRow>();
  const rowByProjectedId = new Map<string, BeltReviewCursorRow>();
  const rowByQuestionTargetId = new Map<string, BeltReviewCursorRow>();
  const rowByVersionEntryKey = new Map<string, BeltReviewCursorRow>();
  const rowByVersionTargetId = new Map<string, BeltReviewCursorRow>();

  let alreadyAnswered = 0;
  let blocked = 0;
  let downloadPending = 0;
  let loadPending = 0;

  const providerStats = new Map<
    string,
    { alreadyAnswered: number; blocked: number }
  >();

  for (const entry of normalizedInputs) {
    const versionEntry = entryByProjectedId.get(entry.identity.key);
    if (versionEntry === undefined) {
      throw new TypeError("Missing version navigation entry for review row");
    }
    const status = rowStatus(entry.item);
    const pending = versionEntry.pending;
    if (pending) {
      if (entry.operation === "download") downloadPending += 1;
      else loadPending += 1;
    } else if (status === "already-answered") {
      alreadyAnswered += 1;
      const stats = providerStats.get(entry.providerKey) ?? {
        alreadyAnswered: 0,
        blocked: 0,
      };
      stats.alreadyAnswered += 1;
      providerStats.set(entry.providerKey, stats);
    } else {
      blocked += 1;
      const stats = providerStats.get(entry.providerKey) ?? {
        alreadyAnswered: 0,
        blocked: 0,
      };
      stats.blocked += 1;
      providerStats.set(entry.providerKey, stats);
    }

    const row: BeltReviewCursorRow = Object.freeze({
      identity: entry.identity,
      projectedRowId: entry.identity.key,
      questionTargetId: uniqueTargetId(
        "question",
        entry.identity.key,
        usedQuestionTargetIds,
      ),
      versionEntryKey: versionEntry.key,
      versionTargetId: uniqueTargetId(
        "version",
        versionEntry.key,
        usedVersionTargetIds,
      ),
      operation: entry.operation,
      operationLabel: operationLabel(entry.operation),
      provider: entry.canonicalProvider,
      providerKey: entry.providerKey,
      providerDisplayName:
        displayNames.get(entry.providerKey) ?? entry.rawDisplayName,
      providerLabel: labels.get(entry.providerKey) ?? entry.rawDisplayName,
      scope: versionEntry.scope,
      status,
      pending,
      existingAnswer: entry.existingAnswer,
      item: entry.item,
    });

    allRows.push(row);
    rowByIdentityKey.set(row.identity.key, row);
    rowByProjectedId.set(row.projectedRowId, row);
    rowByQuestionTargetId.set(row.questionTargetId, row);
    rowByVersionEntryKey.set(row.versionEntryKey, row);
    rowByVersionTargetId.set(row.versionTargetId, row);
  }

  const navState = providerNav.state();
  const unsortedGroups: BeltReviewCursorProviderGroup[] = navState.groups.map(
    (group) => {
      const questions = group.items
        .map((projectedItem) => rowByProjectedId.get(projectedItem.id)!)
        .sort(compareQuestions);
      const stats = providerStats.get(group.key) ?? {
        alreadyAnswered: 0,
        blocked: 0,
      };
      const downloadPendingCount = questions.filter(
        (question) => question.operation === "download",
      ).length;
      const loadPendingCount = questions.length - downloadPendingCount;
      return Object.freeze({
        key: group.key,
        targetId: group.targetId,
        provider: group.provider,
        displayName:
          displayNames.get(group.key) ??
          group.provider ??
          FALLBACK_PROVIDER_LABEL,
        label: labels.get(group.key) ?? group.label,
        pendingCount: questions.length,
        downloadPendingCount,
        loadPendingCount,
        alreadyAnsweredCount: stats.alreadyAnswered,
        blockedCount: stats.blocked,
        questions: Object.freeze(questions),
      });
    },
  );

  let orderedGroups: readonly BeltReviewCursorProviderGroup[] = unsortedGroups;
  if (request.providerOrder !== undefined && request.providerOrder.length > 0) {
    const rankByKey = new Map<string, number>();
    request.providerOrder.forEach((provider, index) => {
      const key = providerGroupKey(provider);
      if (!rankByKey.has(key)) {
        rankByKey.set(key, index);
      }
    });
    const baseIndex = new Map<string, number>(
      unsortedGroups.map((group, index) => [group.key, index]),
    );
    orderedGroups = [...unsortedGroups].sort((left, right) => {
      const leftRank = rankByKey.get(left.key);
      const rightRank = rankByKey.get(right.key);
      if (leftRank !== undefined && rightRank !== undefined) {
        return leftRank - rightRank;
      }
      if (leftRank !== undefined) return -1;
      if (rightRank !== undefined) return 1;
      return (baseIndex.get(left.key) ?? 0) - (baseIndex.get(right.key) ?? 0);
    });
  }

  const frozenGroups = Object.freeze(orderedGroups);
  const groupByKey = new Map<string, BeltReviewCursorProviderGroup>();
  const groupIndexByKey = new Map<string, number>();
  const pendingRows: BeltReviewCursorRow[] = [];
  const pendingIndexByKey = new Map<string, number>();

  frozenGroups.forEach((group, groupIndex) => {
    groupByKey.set(group.key, group);
    groupIndexByKey.set(group.key, groupIndex);
    for (const question of group.questions) {
      pendingIndexByKey.set(question.identity.key, pendingRows.length);
      pendingRows.push(question);
    }
  });

  const snapshot: CompiledSnapshot = {
    requestId: request.requestId,
    belt: request.belt,
    allRows: Object.freeze(allRows),
    rowByIdentityKey,
    rowByProjectedId,
    rowByQuestionTargetId,
    rowByVersionEntryKey,
    rowByVersionTargetId,
    pendingRows: Object.freeze(pendingRows),
    pendingIndexByKey,
    providerGroups: frozenGroups,
    groupByKey,
    groupIndexByKey,
    versionNavigation,
    projectedRequest,
    totalRows: allRows.length,
    pendingQuestions: pendingRows.length,
    downloadPending,
    loadPending,
    alreadyAnswered,
    blocked,
  };

  return { snapshot, providerNav };
}

function versionsForFocusedQuestion(
  snapshot: CompiledSnapshot,
  focusedQuestion: BeltReviewCursorRow | null,
  inspectedVersion: BeltReviewCursorRow | null,
): readonly BeltReviewCursorVersionItem[] {
  if (focusedQuestion === null) return Object.freeze([]);
  const versions: BeltReviewCursorVersionItem[] = [];
  for (const entry of snapshot.versionNavigation.entries) {
    const row = snapshot.rowByProjectedId.get(entry.targetId);
    if (row === undefined) continue;
    if (
      row.providerKey === focusedQuestion.providerKey &&
      row.identity.subjectKey === focusedQuestion.identity.subjectKey &&
      row.operation === focusedQuestion.operation
    ) {
      versions.push(
        Object.freeze({
          entry,
          row,
          isFocusedQuestion: row.identity.key === focusedQuestion.identity.key,
          isInspected:
            inspectedVersion !== null &&
            row.identity.key === inspectedVersion.identity.key,
        }),
      );
    }
  }
  return Object.freeze(versions);
}

function otherOperationQuestions(
  snapshot: CompiledSnapshot,
  focusedQuestion: BeltReviewCursorRow | null,
): readonly BeltReviewCursorRow[] {
  if (focusedQuestion === null) return Object.freeze([]);
  return Object.freeze(
    snapshot.pendingRows.filter(
      (row) =>
        row.providerKey === focusedQuestion.providerKey &&
        row.identity.subjectKey === focusedQuestion.identity.subjectKey &&
        row.operation !== focusedQuestion.operation,
    ),
  );
}

function explainDisappearance(
  previousQuestion: BeltReviewCursorRow,
  nextSnapshot: CompiledSnapshot,
  survivingGroup: BeltReviewCursorProviderGroup | null,
  newFocusedQuestion: BeltReviewCursorRow | null,
): BeltReviewCursorTransitionNotice {
  const existingExact = nextSnapshot.rowByIdentityKey.get(
    previousQuestion.identity.key,
  );
  let reason: BeltReviewQuestionDisappearanceReason;
  let detail: string;

  if (existingExact !== undefined) {
    if (existingExact.status === "already-answered") {
      reason = "already-answered";
      detail = "is already answered and is not asked again";
    } else {
      reason = "blocked";
      detail = `is now ${statusLabel(existingExact.status).toLowerCase()} and is no longer an approval question`;
    }
  } else if (
    nextSnapshot.allRows.some(
      (row) =>
        row.operation === previousQuestion.operation &&
        row.providerKey === previousQuestion.providerKey &&
        row.identity.subjectKey === previousQuestion.identity.subjectKey,
    )
  ) {
    reason = "version-removed";
    detail = `version ${previousQuestion.item.version} was removed from this review`;
  } else if (
    nextSnapshot.allRows.some(
      (row) =>
        row.providerKey === previousQuestion.providerKey &&
        row.item.id === previousQuestion.item.id &&
        row.item.version === previousQuestion.item.version &&
        row.operation !== previousQuestion.operation,
    )
  ) {
    reason = "operation-removed";
    detail = `no longer has a ${previousQuestion.operation} question`;
  } else if (
    nextSnapshot.allRows.some(
      (row) =>
        row.operation === previousQuestion.operation &&
        row.item.id === previousQuestion.item.id &&
        row.item.version === previousQuestion.item.version &&
        row.providerKey !== previousQuestion.providerKey,
    )
  ) {
    reason = "provider-changed";
    detail = "is no longer under the same provider";
  } else {
    reason = "item-removed";
    detail = "was removed from this review";
  }

  const previousAnswerPresent = previousQuestion.existingAnswer !== null;
  const answerClause = previousAnswerPresent
    ? "Its previous answer was not transferred to any surviving question."
    : "No answer was transferred to any surviving question.";

  const destinationClause =
    survivingGroup === null
      ? "No approval questions remain."
      : newFocusedQuestion === null
        ? `Returned to surviving group ${survivingGroup.label}.`
        : `Returned to surviving group ${survivingGroup.label} (${newFocusedQuestion.operationLabel}: ${newFocusedQuestion.item.name}, version ${newFocusedQuestion.item.version}).`;

  const message = `The focused ${previousQuestion.operationLabel} question for ${previousQuestion.item.name} (${previousQuestion.item.version}) in ${previousQuestion.providerLabel} ${detail}. ${answerClause} ${destinationClause}`;

  return Object.freeze({
    kind: "question-disappeared" as const,
    reason,
    previousQuestion: previousQuestion.identity,
    previousName: previousQuestion.item.name,
    previousProviderLabel: previousQuestion.providerLabel,
    previousAnswerPresent,
    answerTransferred: false as const,
    survivingGroupKey: survivingGroup?.key ?? null,
    survivingGroupLabel: survivingGroup?.label ?? null,
    newFocusedQuestion: newFocusedQuestion?.identity ?? null,
    message,
  });
}

function originDetails(item: ApprovalItem): ViewNode[] {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return [
      el("p", {}, "Repository: ", item.origin.repo),
      el("p", {}, "Folder: ", item.origin.path),
    ];
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return [el("p", {}, "Server: ", item.origin.server)];
  }
  return [];
}

function progressSummaryLine(progress: BeltReviewCursorProgress): string {
  const questionSummary = `${countPhrase(progress.pendingQuestions, "question", "questions")} needing approval (${progress.pendingByOperation.download} download, ${progress.pendingByOperation.load} load)`;
  const nonPendingSummary = `${progress.alreadyAnswered} already answered, ${progress.blocked} blocked`;
  if (progress.focusedQuestionPosition === 0) {
    return `${questionSummary}. ${nonPendingSummary}.`;
  }
  return `Question ${progress.focusedQuestionPosition} of ${progress.pendingQuestions} (${progress.pendingByOperation.download} download, ${progress.pendingByOperation.load} load). ${nonPendingSummary}.`;
}

/**
 * Create a read-only keyboard cursor composing provider-group navigation and
 * item-version navigation over existing belt review rows.
 */
export function createBeltReviewVersionProviderCursor(
  initialRequest: BeltReviewCursorRequest,
): BeltReviewVersionProviderCursor {
  let { snapshot, providerNav } = compileSnapshot(initialRequest, null);
  let mode: BeltReviewCursorMode = "providers";
  let focusedQuestion: BeltReviewCursorRow | null =
    snapshot.providerGroups[0]?.questions[0] ?? null;
  let inspectedVersion: BeltReviewCursorRow | null = focusedQuestion;
  let notice: BeltReviewCursorTransitionNotice | null = null;

  function syncProviderNavigation(providerKey: string | null): void {
    if (providerKey === null) return;
    const group = snapshot.groupByKey.get(providerKey);
    if (group === undefined) return;
    providerNav.handle({
      action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
      request: [snapshot.requestId],
      group: [group.targetId],
    });
  }

  syncProviderNavigation(focusedQuestion?.providerKey ?? null);

  function computeProgress(
    versions: readonly BeltReviewCursorVersionItem[],
  ): BeltReviewCursorProgress {
    const focusedProviderKey = focusedQuestion?.providerKey ?? null;
    const focusedProviderIndex =
      focusedProviderKey === null
        ? -1
        : (snapshot.groupIndexByKey.get(focusedProviderKey) ?? -1);
    const focusedGroup =
      focusedProviderKey === null
        ? null
        : (snapshot.groupByKey.get(focusedProviderKey) ?? null);
    const focusedProviderQuestionIndex =
      focusedGroup === null || focusedQuestion === null
        ? -1
        : focusedGroup.questions.findIndex(
            (candidate) =>
              candidate.identity.key === focusedQuestion!.identity.key,
          );
    const focusedQuestionIndex =
      focusedQuestion === null
        ? -1
        : (snapshot.pendingIndexByKey.get(focusedQuestion.identity.key) ?? -1);

    const activeVersionKey =
      inspectedVersion?.identity.key ?? focusedQuestion?.identity.key ?? null;
    const focusedVersionIndex =
      activeVersionKey === null
        ? -1
        : versions.findIndex(
            (item) => item.row.identity.key === activeVersionKey,
          );

    const focusedItemPendingVersionCount = versions.filter(
      (item) => item.row.pending,
    ).length;
    const focusedItemAlreadyAnsweredVersionCount = versions.filter(
      (item) => item.row.status === "already-answered",
    ).length;

    return Object.freeze({
      totalRows: snapshot.totalRows,
      pendingQuestions: snapshot.pendingQuestions,
      pendingByOperation: Object.freeze({
        total: snapshot.pendingQuestions,
        download: snapshot.downloadPending,
        load: snapshot.loadPending,
      }),
      alreadyAnswered: snapshot.alreadyAnswered,
      blocked: snapshot.blocked,
      providerCount: snapshot.providerGroups.length,
      focusedProviderIndex,
      focusedProviderPosition:
        focusedProviderIndex === -1 ? 0 : focusedProviderIndex + 1,
      focusedProviderPending: focusedGroup?.pendingCount ?? 0,
      focusedProviderQuestionIndex,
      focusedProviderQuestionPosition:
        focusedProviderQuestionIndex === -1
          ? 0
          : focusedProviderQuestionIndex + 1,
      focusedQuestionIndex,
      focusedQuestionPosition:
        focusedQuestionIndex === -1 ? 0 : focusedQuestionIndex + 1,
      focusedItemVersionCount: versions.length,
      focusedItemPendingVersionCount,
      focusedItemAlreadyAnsweredVersionCount,
      focusedVersionIndex,
      focusedVersionPosition:
        focusedVersionIndex === -1 ? 0 : focusedVersionIndex + 1,
    });
  }

  function state(): BeltReviewCursorState {
    const versions = versionsForFocusedQuestion(
      snapshot,
      focusedQuestion,
      inspectedVersion,
    );
    const progress = computeProgress(versions);
    const focusedGroup =
      focusedQuestion === null
        ? null
        : (snapshot.groupByKey.get(focusedQuestion.providerKey) ?? null);
    const otherOps = otherOperationQuestions(snapshot, focusedQuestion);

    return Object.freeze({
      requestId: snapshot.requestId,
      belt: snapshot.belt,
      readOnly: true as const,
      permissionsChanged: false as const,
      mode,
      providerGroups: snapshot.providerGroups,
      focusedProviderKey: focusedGroup?.key ?? null,
      focusedProviderIndex: progress.focusedProviderIndex,
      focusedProviderTargetId: focusedGroup?.targetId ?? null,
      focusedQuestion,
      focusedQuestionKey: focusedQuestion?.identity.key ?? null,
      focusedItemVersions: versions,
      inspectedVersion,
      inspectedVersionEntryKey: inspectedVersion?.versionEntryKey ?? null,
      otherOperationQuestionsForFocusedItem: otherOps,
      progress,
      notice,
      providerNavigation: providerNav.state(),
      versionNavigation: snapshot.versionNavigation,
    });
  }

  function refuseAction(
    reason:
      | "stale-request"
      | "stale-version"
      | "unknown-target"
      | "unsupported-action",
    message: string,
  ): PickerView {
    notice = Object.freeze({
      kind: "action-refused" as const,
      reason,
      answerTransferred: false as const,
      message,
    });
    return view();
  }

  function renderProvidersView(current: BeltReviewCursorState): PickerView {
    if (current.providerGroups.length === 0) {
      const body: ViewNode[] = [
        el("p", {}, `Review new items in ${current.belt}.`),
      ];
      if (current.notice !== null) {
        body.push(el("p", {}, current.notice.message));
      }
      body.push(
        el(
          "section",
          { "aria-label": "Review progress" },
          el("h2", {}, "Review progress"),
          el("p", {}, progressSummaryLine(current.progress)),
        ),
        el("p", {}, "No items need approval."),
      );
      return {
        title: "Review belt providers",
        body,
        announcement:
          current.notice !== null
            ? current.notice.message
            : "No items need approval.",
      };
    }

    const focusedGroup =
      current.focusedProviderIndex >= 0
        ? current.providerGroups[current.focusedProviderIndex]!
        : null;

    const progressNodes: ViewNode[] = [
      el("h2", {}, "Review progress"),
      el("p", {}, progressSummaryLine(current.progress)),
    ];
    if (focusedGroup !== null && current.focusedQuestion !== null) {
      progressNodes.push(
        el(
          "p",
          {},
          `Provider ${current.progress.focusedProviderPosition} of ${current.progress.providerCount}: ${focusedGroup.label} (${countPhrase(focusedGroup.pendingCount, "question", "questions")}, question ${current.progress.focusedProviderQuestionPosition} of ${focusedGroup.pendingCount} in group).`,
        ),
        el(
          "p",
          {},
          `Focused question: ${current.focusedQuestion.operationLabel}: ${current.focusedQuestion.item.name} (${current.focusedQuestion.item.version}). ${countPhrase(current.progress.focusedItemVersionCount, "version", "versions")} for this item (${current.progress.focusedItemPendingVersionCount} needing approval, ${current.progress.focusedItemAlreadyAnsweredVersionCount} already answered).`,
        ),
      );
      if (current.otherOperationQuestionsForFocusedItem.length > 0) {
        const otherLabels = current.otherOperationQuestionsForFocusedItem
          .map((row) => row.operationLabel)
          .join(", ");
        progressNodes.push(
          el(
            "p",
            {},
            `Separate ${otherLabels} question also exists for ${current.focusedQuestion.item.name} and stays distinct from ${current.focusedQuestion.operationLabel}.`,
          ),
        );
      }
    }

    const providerControls: ViewNode[] = [
      el("h2", {}, `Providers (${current.providerGroups.length})`),
      el(
        "ul",
        {},
        ...current.providerGroups.map((group) => {
          const isFocused = group.key === current.focusedProviderKey;
          return el(
            "li",
            {},
            actionForm(
              BELT_REVIEW_PROVIDER_FOCUS_ACTION,
              { request: current.requestId, group: group.targetId },
              el(
                "button",
                {
                  type: "submit",
                  ...(isFocused ? { "aria-current": "true" } : {}),
                },
                `${group.label} (${group.pendingCount})`,
              ),
            ),
          );
        }),
      ),
    ];

    if (current.focusedProviderIndex > 0) {
      providerControls.push(
        actionForm(
          BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Previous provider group"),
        ),
      );
    }
    if (
      current.focusedProviderIndex >= 0 &&
      current.focusedProviderIndex + 1 < current.providerGroups.length
    ) {
      providerControls.push(
        actionForm(
          BELT_REVIEW_PROVIDER_NEXT_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Next provider group"),
        ),
      );
    }

    const groupSections = current.providerGroups.map((group) => {
      const isFocusedProvider = group.key === current.focusedProviderKey;
      const questionControls: ViewNode[] = [];
      if (isFocusedProvider) {
        if (current.progress.focusedProviderQuestionIndex > 0) {
          questionControls.push(
            actionForm(
              BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION,
              { request: current.requestId },
              el("button", { type: "submit" }, "Previous question in provider"),
            ),
          );
        }
        if (
          current.progress.focusedProviderQuestionIndex >= 0 &&
          current.progress.focusedProviderQuestionIndex + 1 <
            group.questions.length
        ) {
          questionControls.push(
            actionForm(
              BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION,
              { request: current.requestId },
              el("button", { type: "submit" }, "Next question in provider"),
            ),
          );
        }
      }

      const ambiguousQuestionKey = (row: BeltReviewCursorRow): string =>
        JSON.stringify([row.operation, row.item.name, row.item.version]);
      const questionLabelCounts = new Map<string, number>();
      for (const row of group.questions) {
        const key = ambiguousQuestionKey(row);
        questionLabelCounts.set(key, (questionLabelCounts.get(key) ?? 0) + 1);
      }

      return el(
        "section",
        {},
        el(
          "h3",
          {
            id: group.targetId,
            tabindex: "-1",
            ...(isFocusedProvider ? { "aria-current": "true" } : {}),
          },
          `${group.label} (${group.pendingCount})`,
        ),
        ...questionControls,
        ...group.questions.map((row) => {
          const isFocusedQuestion =
            current.focusedQuestionKey === row.identity.key;
          const flags =
            row.item.flags.length === 0 ? ["No flags"] : row.item.flags;
          const disambiguator =
            (questionLabelCounts.get(ambiguousQuestionKey(row)) ?? 0) > 1
              ? ` · ${row.scope}`
              : "";
          const questionDescriptor = `${row.operationLabel}: ${row.item.name}${disambiguator} (${row.item.version})`;
          return el(
            "section",
            {},
            el(
              "h4",
              {
                id: row.questionTargetId,
                tabindex: "-1",
                ...(isFocusedQuestion ? { "aria-current": "true" } : {}),
              },
              questionDescriptor,
            ),
            el("p", {}, `${row.item.kind}: `, el("strong", {}, row.item.name)),
            el("p", {}, "Operation: ", row.operationLabel),
            el("p", {}, "Provider: ", row.providerLabel),
            ...originDetails(row.item),
            el("p", {}, "Scope: ", row.scope),
            el("p", {}, "Version: ", row.item.version),
            el("p", {}, "Trust: ", row.item.trust),
            el("p", {}, "Flags: ", flags.join(", ")),
            actionForm(
              BELT_REVIEW_CURSOR_QUESTION_FOCUS_ACTION,
              { request: current.requestId, question: row.questionTargetId },
              el(
                "button",
                {
                  type: "submit",
                  ...(isFocusedQuestion ? { "aria-current": "true" } : {}),
                },
                `Focus ${row.operationLabel} question: ${row.item.name}${disambiguator} (${row.item.version})`,
              ),
            ),
            actionForm(
              BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION,
              { request: current.requestId, question: row.questionTargetId },
              el(
                "button",
                { type: "submit" },
                `Browse versions for ${questionDescriptor}`,
              ),
            ),
          );
        }),
      );
    });

    const body: ViewNode[] = [
      el("p", {}, `Review new items in ${current.belt}.`),
    ];
    if (current.notice !== null) {
      body.push(el("p", {}, current.notice.message));
    }
    body.push(
      el("section", { "aria-label": "Review progress" }, ...progressNodes),
      el("section", { "aria-label": "Provider groups" }, ...providerControls),
      ...groupSections,
    );

    const baseAnnouncement =
      focusedGroup !== null && current.focusedQuestion !== null
        ? `Focused ${focusedGroup.label} (${countPhrase(focusedGroup.pendingCount, "question", "questions")}), provider ${current.progress.focusedProviderPosition} of ${current.progress.providerCount}, ${current.focusedQuestion.operationLabel} question ${current.progress.focusedQuestionPosition} of ${current.progress.pendingQuestions}: ${current.focusedQuestion.item.name} (${current.focusedQuestion.item.version}).`
        : "No items need approval.";

    return {
      title: "Review belt providers",
      body,
      announcement:
        current.notice !== null
          ? `${current.notice.message} ${baseAnnouncement}`
          : baseAnnouncement,
    };
  }

  function renderVersionsView(current: BeltReviewCursorState): PickerView {
    const focused = current.focusedQuestion;
    if (focused === null) {
      return renderProvidersView(current);
    }
    const focusedGroup =
      current.focusedProviderIndex >= 0
        ? current.providerGroups[current.focusedProviderIndex]!
        : null;
    const inspected = current.inspectedVersion ?? focused;

    const progressNodes: ViewNode[] = [
      el("h2", {}, "Review progress"),
      el("p", {}, progressSummaryLine(current.progress)),
      el(
        "p",
        {},
        `Provider ${current.progress.focusedProviderPosition} of ${current.progress.providerCount}: ${focusedGroup?.label ?? focused.providerLabel} (question ${current.progress.focusedProviderQuestionPosition} of ${current.progress.focusedProviderPending} in group).`,
      ),
      el(
        "p",
        {},
        `Version ${current.progress.focusedVersionPosition} of ${current.progress.focusedItemVersionCount} for ${focused.operationLabel}: ${focused.item.name} (${current.progress.focusedItemPendingVersionCount} needing approval, ${current.progress.focusedItemAlreadyAnsweredVersionCount} already answered).`,
      ),
    ];

    if (current.otherOperationQuestionsForFocusedItem.length > 0) {
      const otherLabels = current.otherOperationQuestionsForFocusedItem
        .map((row) => row.operationLabel)
        .join(", ");
      progressNodes.push(
        el(
          "p",
          {},
          `Separate ${otherLabels} question also exists for ${focused.item.name} and stays distinct from ${focused.operationLabel}.`,
        ),
      );
    }

    progressNodes.push(
      actionForm(
        BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION,
        { request: current.requestId },
        el("button", { type: "submit" }, "Back to providers"),
      ),
    );

    const versionLabelCounts = new Map<string, number>();
    for (const versionItem of current.focusedItemVersions) {
      const label = versionItem.row.item.version;
      versionLabelCounts.set(label, (versionLabelCounts.get(label) ?? 0) + 1);
    }

    const versionControls: ViewNode[] = [
      el(
        "h2",
        {},
        `Versions for ${focused.operationLabel}: ${focused.item.name} (${current.focusedItemVersions.length})`,
      ),
      el(
        "ul",
        {},
        ...current.focusedItemVersions.map((versionItem) => {
          const badge = versionItem.isFocusedQuestion
            ? " — Focused question"
            : "";
          const disambiguator =
            (versionLabelCounts.get(versionItem.row.item.version) ?? 0) > 1
              ? ` · ${versionItem.row.item.id}`
              : "";
          return el(
            "li",
            {},
            actionForm(
              BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION,
              {
                request: current.requestId,
                version: versionItem.entry.key,
              },
              el(
                "button",
                {
                  type: "submit",
                  ...(versionItem.isInspected
                    ? { "aria-current": "true" }
                    : {}),
                },
                `${versionItem.row.item.version}${disambiguator} (${statusLabel(versionItem.row.status)}${badge})`,
              ),
            ),
          );
        }),
      ),
    ];

    if (current.progress.focusedVersionIndex > 0) {
      versionControls.push(
        actionForm(
          BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Previous version"),
        ),
      );
    }
    if (
      current.progress.focusedVersionIndex >= 0 &&
      current.progress.focusedVersionIndex + 1 <
        current.focusedItemVersions.length
    ) {
      versionControls.push(
        actionForm(
          BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION,
          { request: current.requestId },
          el("button", { type: "submit" }, "Next version"),
        ),
      );
    }

    const versionSections = current.focusedItemVersions.map((versionItem) => {
      const row = versionItem.row;
      const flags = row.item.flags.length === 0 ? ["No flags"] : row.item.flags;
      const extraNote: ViewNode[] = [];
      if (!row.pending) {
        extraNote.push(
          el(
            "p",
            {},
            row.status === "already-answered"
              ? `Already answered — not asked again. Returning to providers resumes ${focused.operationLabel}: ${focused.item.name} (${focused.item.version}).`
              : `${statusLabel(row.status)} — not an approval question. Returning to providers resumes ${focused.operationLabel}: ${focused.item.name} (${focused.item.version}).`,
          ),
        );
      }
      return el(
        "section",
        {},
        el(
          "h3",
          {
            id: row.versionTargetId,
            tabindex: "-1",
            ...(versionItem.isInspected ? { "aria-current": "true" } : {}),
          },
          `${row.item.version} — ${statusLabel(row.status)}`,
        ),
        el("p", {}, `${row.item.kind}: `, el("strong", {}, row.item.name)),
        el("p", {}, "Operation: ", row.operationLabel),
        el("p", {}, "Provider: ", row.providerLabel),
        ...originDetails(row.item),
        el("p", {}, "Scope: ", row.scope),
        el("p", {}, "Version: ", row.item.version),
        el("p", {}, "Trust: ", row.item.trust),
        el("p", {}, "Flags: ", flags.join(", ")),
        el("p", {}, "Status: ", statusLabel(row.status)),
        ...extraNote,
      );
    });

    const body: ViewNode[] = [
      el(
        "p",
        {},
        `Browsing versions for ${focused.operationLabel}: ${focused.item.name} in ${focused.providerLabel}.`,
      ),
    ];
    if (current.notice !== null) {
      body.push(el("p", {}, current.notice.message));
    }
    body.push(
      el("section", { "aria-label": "Review progress" }, ...progressNodes),
      el("section", { "aria-label": "Item versions" }, ...versionControls),
      ...versionSections,
    );

    const baseAnnouncement = `Browsing versions for ${focused.operationLabel} ${focused.item.name} in ${focused.providerLabel}: version ${current.progress.focusedVersionPosition} of ${current.progress.focusedItemVersionCount} (${inspected.item.version}, ${statusLabel(inspected.status)}). Question ${current.progress.focusedQuestionPosition} of ${current.progress.pendingQuestions}.`;

    return {
      title: "Review item versions",
      body,
      announcement:
        current.notice !== null
          ? `${current.notice.message} ${baseAnnouncement}`
          : baseAnnouncement,
    };
  }

  function view(): PickerView {
    const current = state();
    return current.mode === "versions"
      ? renderVersionsView(current)
      : renderProvidersView(current);
  }

  function focusProviderGroup(
    group: BeltReviewCursorProviderGroup,
  ): PickerView {
    mode = "providers";
    syncProviderNavigation(group.key);
    if (focusedQuestion === null || focusedQuestion.providerKey !== group.key) {
      focusedQuestion = group.questions[0] ?? null;
    }
    inspectedVersion = focusedQuestion;
    notice = null;
    return view();
  }

  function selectVersionEntry(
    versions: readonly BeltReviewCursorVersionItem[],
    candidateKey: string,
  ): PickerView {
    const matched = versions.find(
      (item) =>
        item.entry.key === candidateKey ||
        item.row.versionTargetId === candidateKey,
    );
    if (matched === undefined) {
      return refuseAction(
        "stale-version",
        "That version is no longer part of the focused item in this snapshot. Focus did not change and no answer was transferred.",
      );
    }
    const navResult = navigateBeltReviewVersionEntry(
      snapshot.versionNavigation,
      matched.entry.key,
    );
    if (navResult.status !== "selected") {
      return refuseAction(
        "stale-version",
        "That version entry is stale and cannot be focused. Focus did not change and no answer was transferred.",
      );
    }
    inspectedVersion = matched.row;
    if (navResult.pending && matched.row.pending) {
      focusedQuestion = matched.row;
    }
    notice = null;
    return view();
  }

  function handle(values: ActionValues): PickerView {
    if (
      values === null ||
      typeof values !== "object" ||
      Array.isArray(values)
    ) {
      return refuseAction(
        "unsupported-action",
        "Invalid navigation input. Focus did not change and no permissions changed.",
      );
    }

    const postedRequest = singleValue(values, "request");
    if (postedRequest !== snapshot.requestId) {
      return refuseAction(
        "stale-request",
        "The review snapshot changed since that control was rendered. Focus did not change and no answer was transferred.",
      );
    }

    const action = singleValue(values, "action");
    if (action === BELT_REVIEW_PROVIDER_FOCUS_ACTION) {
      const requestedTargetId = singleValue(values, "group");
      if (requestedTargetId === null) {
        return refuseAction(
          "unknown-target",
          "Missing provider group target. Focus did not change.",
        );
      }
      const group = snapshot.providerGroups.find(
        (candidate) => candidate.targetId === requestedTargetId,
      );
      if (group === undefined) {
        return refuseAction(
          "unknown-target",
          "That provider group is not in the current review. Focus did not change.",
        );
      }
      return focusProviderGroup(group);
    }

    if (action === BELT_REVIEW_PROVIDER_PREVIOUS_ACTION) {
      const currentIndex =
        focusedQuestion === null
          ? -1
          : (snapshot.groupIndexByKey.get(focusedQuestion.providerKey) ?? -1);
      if (currentIndex > 0) {
        return focusProviderGroup(snapshot.providerGroups[currentIndex - 1]!);
      }
      return view();
    }

    if (action === BELT_REVIEW_PROVIDER_NEXT_ACTION) {
      const currentIndex =
        focusedQuestion === null
          ? -1
          : (snapshot.groupIndexByKey.get(focusedQuestion.providerKey) ?? -1);
      if (
        currentIndex >= 0 &&
        currentIndex + 1 < snapshot.providerGroups.length
      ) {
        return focusProviderGroup(snapshot.providerGroups[currentIndex + 1]!);
      }
      return view();
    }

    if (action === BELT_REVIEW_CURSOR_QUESTION_FOCUS_ACTION) {
      const requestedQuestion = singleValue(values, "question");
      if (requestedQuestion === null) {
        return refuseAction(
          "unknown-target",
          "Missing question target. Focus did not change.",
        );
      }
      const targetRow = snapshot.rowByQuestionTargetId.get(requestedQuestion);
      if (targetRow === undefined || !targetRow.pending) {
        return refuseAction(
          "unknown-target",
          "That question is not pending approval in the current review. Focus did not change.",
        );
      }
      mode = "providers";
      focusedQuestion = targetRow;
      inspectedVersion = targetRow;
      syncProviderNavigation(targetRow.providerKey);
      notice = null;
      return view();
    }

    if (
      action === BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION ||
      action === BELT_REVIEW_CURSOR_QUESTION_NEXT_ACTION
    ) {
      if (focusedQuestion === null) return view();
      const group = snapshot.groupByKey.get(focusedQuestion.providerKey);
      if (group === undefined) return view();
      const index = group.questions.findIndex(
        (candidate) => candidate.identity.key === focusedQuestion!.identity.key,
      );
      const nextIndex =
        action === BELT_REVIEW_CURSOR_QUESTION_PREVIOUS_ACTION
          ? index - 1
          : index + 1;
      if (nextIndex >= 0 && nextIndex < group.questions.length) {
        mode = "providers";
        focusedQuestion = group.questions[nextIndex]!;
        inspectedVersion = focusedQuestion;
        notice = null;
      }
      return view();
    }

    if (action === BELT_REVIEW_CURSOR_OPEN_VERSIONS_ACTION) {
      const requestedQuestion = singleValue(values, "question");
      let targetQuestion = focusedQuestion;
      if (requestedQuestion !== null) {
        const candidate = snapshot.rowByQuestionTargetId.get(requestedQuestion);
        if (candidate === undefined || !candidate.pending) {
          return refuseAction(
            "unknown-target",
            "That question is not pending approval in the current review. Focus did not change.",
          );
        }
        targetQuestion = candidate;
      }
      if (targetQuestion === null) {
        return refuseAction(
          "unknown-target",
          "There is no focused approval question whose versions can be browsed.",
        );
      }
      const navResult = navigateBeltReviewVersionEntry(
        snapshot.versionNavigation,
        targetQuestion.versionEntryKey,
      );
      if (navResult.status !== "selected") {
        return refuseAction(
          "stale-version",
          "The focused question version is no longer available in this snapshot.",
        );
      }
      focusedQuestion = targetQuestion;
      inspectedVersion = targetQuestion;
      syncProviderNavigation(targetQuestion.providerKey);
      mode = "versions";
      notice = null;
      return view();
    }

    if (action === BELT_REVIEW_CURSOR_VERSION_FOCUS_ACTION) {
      if (mode !== "versions" || focusedQuestion === null) {
        return refuseAction(
          "unsupported-action",
          "Version selection is only available while browsing versions of a focused item.",
        );
      }
      const requestedVersion = singleValue(values, "version");
      if (requestedVersion === null) {
        return refuseAction(
          "stale-version",
          "Missing version target. Focus did not change.",
        );
      }
      const versions = versionsForFocusedQuestion(
        snapshot,
        focusedQuestion,
        inspectedVersion,
      );
      return selectVersionEntry(versions, requestedVersion);
    }

    if (
      action === BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION ||
      action === BELT_REVIEW_CURSOR_VERSION_NEXT_ACTION
    ) {
      if (mode !== "versions" || focusedQuestion === null) {
        return refuseAction(
          "unsupported-action",
          "Version stepping is only available while browsing versions of a focused item.",
        );
      }
      const versions = versionsForFocusedQuestion(
        snapshot,
        focusedQuestion,
        inspectedVersion,
      );
      const activeKey =
        inspectedVersion?.identity.key ?? focusedQuestion.identity.key;
      const currentIndex = versions.findIndex(
        (item) => item.row.identity.key === activeKey,
      );
      const nextIndex =
        action === BELT_REVIEW_CURSOR_VERSION_PREVIOUS_ACTION
          ? currentIndex - 1
          : currentIndex + 1;
      if (nextIndex >= 0 && nextIndex < versions.length) {
        return selectVersionEntry(versions, versions[nextIndex]!.entry.key);
      }
      return view();
    }

    if (action === BELT_REVIEW_CURSOR_RETURN_PROVIDERS_ACTION) {
      mode = "providers";
      if (focusedQuestion !== null) {
        syncProviderNavigation(focusedQuestion.providerKey);
        inspectedVersion = focusedQuestion;
      }
      notice = null;
      return view();
    }

    return refuseAction(
      "unsupported-action",
      "This navigation control only moves focus and never changes approvals or permissions.",
    );
  }

  function refresh(nextRequest: BeltReviewCursorRequest): PickerView {
    const previousMode = mode;
    const previousQuestion = focusedQuestion;
    const previousInspected = inspectedVersion;
    const previousProviderKeys = snapshot.providerGroups.map(
      (group) => group.key,
    );
    const previousProviderIndex =
      previousQuestion === null
        ? -1
        : (snapshot.groupIndexByKey.get(previousQuestion.providerKey) ?? -1);
    const previousGroupQuestions =
      previousQuestion === null
        ? []
        : (snapshot.groupByKey.get(previousQuestion.providerKey)?.questions ??
          []);
    const previousQuestionIndexInGroup =
      previousQuestion === null
        ? -1
        : previousGroupQuestions.findIndex(
            (candidate) =>
              candidate.identity.key === previousQuestion.identity.key,
          );

    const compiled = compileSnapshot(nextRequest, providerNav);
    snapshot = compiled.snapshot;
    providerNav = compiled.providerNav;

    if (previousQuestion === null) {
      mode = "providers";
      focusedQuestion = snapshot.providerGroups[0]?.questions[0] ?? null;
      inspectedVersion = focusedQuestion;
      syncProviderNavigation(focusedQuestion?.providerKey ?? null);
      notice = null;
      return view();
    }

    const survivingExact = snapshot.rowByIdentityKey.get(
      previousQuestion.identity.key,
    );
    if (survivingExact !== undefined && survivingExact.pending) {
      focusedQuestion = survivingExact;
      mode = previousMode;
      syncProviderNavigation(survivingExact.providerKey);
      if (previousMode === "versions" && previousInspected !== null) {
        const versions = versionsForFocusedQuestion(
          snapshot,
          survivingExact,
          null,
        );
        const matchingInspected = versions.find(
          (item) => item.row.identity.key === previousInspected.identity.key,
        );
        if (matchingInspected !== undefined) {
          inspectedVersion = matchingInspected.row;
          notice = null;
        } else {
          inspectedVersion = survivingExact;
          notice = Object.freeze({
            kind: "inspected-version-disappeared" as const,
            previousVersion: previousInspected.item.version,
            focusedQuestion: survivingExact.identity,
            answerTransferred: false as const,
            message: `Inspected version ${previousInspected.item.version} is no longer present. Returned version focus to ${survivingExact.item.version} without transferring any answer.`,
          });
        }
      } else {
        inspectedVersion = survivingExact;
        notice = null;
      }
      return view();
    }

    // The exact focused question disappeared: return to the surviving provider
    // group in providers mode without transferring any answer.
    mode = "providers";
    let survivingGroup: BeltReviewCursorProviderGroup | null = null;
    let nextFocused: BeltReviewCursorRow | null = null;

    const sameProviderGroup = snapshot.groupByKey.get(
      previousQuestion.providerKey,
    );
    if (
      sameProviderGroup !== undefined &&
      sameProviderGroup.questions.length > 0
    ) {
      survivingGroup = sameProviderGroup;
      const previousKeysInGroup = previousGroupQuestions.map(
        (candidate) => candidate.identity.key,
      );
      const nextSameGroupKey = previousKeysInGroup
        .slice(previousQuestionIndexInGroup + 1)
        .find((key) =>
          sameProviderGroup.questions.some(
            (candidate) => candidate.identity.key === key,
          ),
        );
      const fallbackSameGroupKey =
        nextSameGroupKey ??
        [
          ...previousKeysInGroup.slice(
            0,
            Math.max(previousQuestionIndexInGroup, 0),
          ),
        ]
          .reverse()
          .find((key) =>
            sameProviderGroup.questions.some(
              (candidate) => candidate.identity.key === key,
            ),
          );
      nextFocused =
        fallbackSameGroupKey !== undefined
          ? (sameProviderGroup.questions.find(
              (candidate) => candidate.identity.key === fallbackSameGroupKey,
            ) ?? sameProviderGroup.questions[0]!)
          : sameProviderGroup.questions[0]!;
    } else if (snapshot.providerGroups.length > 0) {
      const nextProviderKey = previousProviderKeys
        .slice(previousProviderIndex + 1)
        .find((key) => snapshot.groupByKey.has(key));
      const previousProviderKey = [
        ...previousProviderKeys.slice(0, Math.max(previousProviderIndex, 0)),
      ]
        .reverse()
        .find((key) => snapshot.groupByKey.has(key));
      const providerNavKey = providerNav.state().focusedKey;
      const fallbackKey =
        nextProviderKey ??
        previousProviderKey ??
        (providerNavKey !== null && snapshot.groupByKey.has(providerNavKey)
          ? providerNavKey
          : null);
      survivingGroup =
        fallbackKey !== null
          ? (snapshot.groupByKey.get(fallbackKey) ??
            snapshot.providerGroups[0]!)
          : snapshot.providerGroups[
              Math.min(
                Math.max(previousProviderIndex, 0),
                snapshot.providerGroups.length - 1,
              )
            ]!;
      nextFocused = survivingGroup.questions[0] ?? null;
    }

    focusedQuestion = nextFocused;
    inspectedVersion = nextFocused;
    syncProviderNavigation(survivingGroup?.key ?? null);
    notice = explainDisappearance(
      previousQuestion,
      snapshot,
      survivingGroup,
      nextFocused,
    );
    return view();
  }

  return {
    state,
    view,
    handle,
    refresh,
  };
}
