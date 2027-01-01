/** Read-only chronology summarizing smaller-load retry attempts for a returning person. */

import type { RequestedItem } from "../../core/src/smaller-load.ts";
import type { WaitingLoadRetryResult } from "../../core/src/waiting-load-retry.ts";
import type { WaitingRequest } from "../../core/src/waiting-requests.ts";

export type RetryLoadEvidence =
  | {
      readonly status: "not-attempted";
      readonly reason?: string;
    }
  | {
      readonly status: "failed";
      readonly reason: string;
      readonly loadedIds?: readonly string[];
    }
  | {
      readonly status: "loaded";
      readonly loadedIds: readonly string[];
      readonly note?: string;
    };

export type RetryChronologyAttempt = {
  readonly attemptId: string;
  readonly result: WaitingLoadRetryResult;
  readonly evidence?: RetryLoadEvidence;
  readonly at?: string;
};

export type RetryOmissionHistoryInput = {
  readonly belt: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
  };
  readonly originalRequested: readonly RequestedItem[];
  readonly originalWaitingRequest: WaitingRequest;
  readonly attempts: readonly RetryChronologyAttempt[];
};

export type RetryAttemptOutcome =
  | "loaded"
  | "partially-loaded"
  | "no-items-loaded"
  | "proposed-only"
  | "failed"
  | "still-waiting"
  | "refused"
  | "mismatched-request";

export type ItemAttemptRole =
  | "loaded"
  | "already-loaded"
  | "proposed-not-loaded"
  | "left-out"
  | "failed-to-load"
  | "still-waiting"
  | "refused";

export type RetryAttemptSummary = {
  readonly attemptId: string;
  readonly at: string | null;
  readonly planStatus: WaitingLoadRetryResult["plan"]["status"];
  readonly scoreDisplay: string | null;
  readonly scoreLevel: string | null;
  readonly outcome: RetryAttemptOutcome;
  readonly countedAsCompletion: boolean;
  readonly proposedIds: readonly string[];
  readonly leftOutIds: readonly string[];
  readonly confirmedLoadedIds: readonly string[];
  readonly newlyLoadedIds: readonly string[];
  readonly alreadyLoadedIds: readonly string[];
  readonly reason: string | null;
  readonly anomalies: readonly string[];
};

export type LoadedOriginalItem = {
  readonly id: string;
  readonly name: string;
  readonly kind: RequestedItem["kind"];
  readonly tokens: number;
  readonly duplicateName: boolean;
  readonly firstLoadedAttemptId: string;
  readonly loadedInAttemptIds: readonly string[];
};

export type OmittedItemLastStatus =
  | "still-waiting"
  | "left-out"
  | "proposed-only"
  | "failed"
  | "refused"
  | "never-proposed";

export type OmittedOriginalItem = {
  readonly id: string;
  readonly name: string;
  readonly kind: RequestedItem["kind"];
  readonly tokens: number;
  readonly duplicateName: boolean;
  readonly lastStatus: OmittedItemLastStatus;
  readonly reasons: readonly string[];
  readonly attemptIds: readonly string[];
};

export type RetryOmissionHistory = {
  readonly key: string;
  readonly belt: {
    readonly id: string;
    readonly name: string;
    readonly version: string;
  };
  readonly originalWaitingRequest: WaitingRequest;
  readonly originalWaitingRequestStillWaiting: boolean;
  readonly originalRequested: readonly RequestedItem[];
  readonly attempts: readonly RetryAttemptSummary[];
  readonly loadedItems: readonly LoadedOriginalItem[];
  readonly remainingOmitted: readonly OmittedOriginalItem[];
  readonly allOriginalItemsLoaded: boolean;
  readonly completionAttemptCount: number;
  readonly message: string;
};

export type RetryOmissionChronologySummary = {
  readonly histories: readonly RetryOmissionHistory[];
  readonly message: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareBySize(a: RequestedItem, b: RequestedItem): number {
  if (b.tokens !== a.tokens) return b.tokens - a.tokens;
  return compareCodeUnits(a.id, b.id);
}

function historyKey(beltId: string, version: string): string {
  return JSON.stringify([beltId, version]);
}

function cloneRequestedItem(item: RequestedItem): RequestedItem {
  return Object.freeze({
    id: item.id,
    name: item.name,
    kind: item.kind,
    tokens: item.tokens,
  });
}

function cloneWaitingRequest(request: WaitingRequest): WaitingRequest {
  return Object.freeze({
    kind: request.kind,
    itemId: request.itemId,
    itemName: request.itemName,
    version: request.version,
    operation: request.operation,
    reason: request.reason,
    id: request.id,
    askedAt: request.askedAt,
    status: request.status,
    answeredAt: request.answeredAt,
  });
}

function formatItemLabel(
  name: string,
  id: string,
  duplicateName: boolean,
): string {
  const safeName = cleanText(name);
  if (duplicateName) {
    return `${safeName} [id: ${cleanText(id)}]`;
  }
  return safeName;
}

function validateHistoryInput(input: RetryOmissionHistoryInput): void {
  if (input === null || typeof input !== "object") {
    throw new TypeError("History input must be an object");
  }
  if (
    !input.belt ||
    !nonblank(input.belt.id) ||
    !nonblank(input.belt.name) ||
    !nonblank(input.belt.version)
  ) {
    throw new TypeError("Belt id, name, and version must be non-blank strings");
  }
  if (!Array.isArray(input.originalRequested)) {
    throw new TypeError("originalRequested must be an array");
  }
  const seenIds = new Set<string>();
  for (const item of input.originalRequested) {
    if (!item || !nonblank(item.id) || !nonblank(item.name)) {
      throw new TypeError("Each original item must have non-blank id and name");
    }
    if (seenIds.has(item.id)) {
      throw new TypeError(
        `Duplicate original requested item id: ${cleanText(item.id)}`,
      );
    }
    seenIds.add(item.id);
  }
  const req = input.originalWaitingRequest;
  if (!req || typeof req !== "object" || !nonblank(req.id)) {
    throw new TypeError("originalWaitingRequest must be a waiting request");
  }
  if (
    req.itemId !== input.belt.id ||
    req.version !== input.belt.version ||
    req.kind !== "score" ||
    req.operation !== "load"
  ) {
    throw new TypeError(
      "originalWaitingRequest does not match the belt version score load request",
    );
  }
  if (!Array.isArray(input.attempts)) {
    throw new TypeError("attempts must be an array");
  }
}

function matchesOriginalRequest(
  candidate: WaitingRequest | null,
  original: WaitingRequest,
): boolean {
  if (candidate === null || candidate === undefined) return false;
  return (
    candidate.id === original.id &&
    candidate.kind === original.kind &&
    candidate.itemId === original.itemId &&
    candidate.version === original.version &&
    candidate.operation === original.operation
  );
}

function summarizeHistory(
  input: RetryOmissionHistoryInput,
): RetryOmissionHistory {
  validateHistoryInput(input);

  const belt = Object.freeze({
    id: input.belt.id,
    name: input.belt.name,
    version: input.belt.version,
  });
  const key = historyKey(belt.id, belt.version);
  const originalWaitingRequest = cloneWaitingRequest(
    input.originalWaitingRequest,
  );
  const originalWaitingRequestStillWaiting =
    originalWaitingRequest.status === "waiting" &&
    originalWaitingRequest.answeredAt === null;

  const originalRequested = Object.freeze(
    [...input.originalRequested].sort(compareBySize).map(cloneRequestedItem),
  );
  const originalById = new Map<string, RequestedItem>();
  const nameCounts = new Map<string, number>();
  for (const item of originalRequested) {
    originalById.set(item.id, item);
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }
  const isDuplicateName = (name: string): boolean =>
    (nameCounts.get(name) ?? 0) > 1;

  const loadedInAttempts = new Map<string, string[]>();
  const itemReasons = new Map<string, string[]>();
  const itemAttemptIds = new Map<string, string[]>();
  const itemLastStatus = new Map<string, OmittedItemLastStatus>();

  for (const item of originalRequested) {
    itemReasons.set(item.id, []);
    itemAttemptIds.set(item.id, []);
    itemLastStatus.set(item.id, "never-proposed");
  }

  const recordItemNote = (
    id: string,
    attemptId: string,
    status: OmittedItemLastStatus,
    reason: string,
  ): void => {
    if (!originalById.has(id)) return;
    const ids = itemAttemptIds.get(id)!;
    if (!ids.includes(attemptId)) {
      ids.push(attemptId);
    }
    const reasons = itemReasons.get(id)!;
    if (!reasons.includes(reason)) {
      reasons.push(reason);
    }
    itemLastStatus.set(id, status);
  };

  const seenAttemptIds = new Set<string>();
  const attemptSummaries: RetryAttemptSummary[] = [];
  let completionAttemptCount = 0;

  for (const attempt of input.attempts) {
    if (!nonblank(attempt.attemptId)) {
      throw new TypeError("Each attempt must have a non-blank attemptId");
    }
    if (seenAttemptIds.has(attempt.attemptId)) {
      throw new TypeError(
        `Duplicate attemptId: ${cleanText(attempt.attemptId)}`,
      );
    }
    seenAttemptIds.add(attempt.attemptId);

    const at = typeof attempt.at === "string" ? attempt.at : null;
    const { result, evidence } = attempt;
    const { plan } = result;
    const anomalies: string[] = [];

    if (plan.status === "refused") {
      if (evidence?.status === "loaded" && evidence.loadedIds.length > 0) {
        anomalies.push(
          "Evidence claimed items loaded for a refused attempt; ignored.",
        );
      }
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: "refused",
          scoreDisplay: null,
          scoreLevel: null,
          outcome: "refused",
          countedAsCompletion: false,
          proposedIds: Object.freeze([]),
          leftOutIds: Object.freeze([]),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason: plan.reason,
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    if (
      !matchesOriginalRequest(result.waitingRequest, originalWaitingRequest)
    ) {
      anomalies.push(
        "Waiting request does not match this belt version's original request; ignored.",
      );
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: plan.status,
          scoreDisplay: plan.score.display,
          scoreLevel: plan.score.level,
          outcome: "mismatched-request",
          countedAsCompletion: false,
          proposedIds: Object.freeze([]),
          leftOutIds: Object.freeze([]),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason:
            "Retry result does not reference the original waiting request for this belt version.",
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    if (plan.status === "waiting") {
      const proposedIds = plan.bySize.map((item) => item.id);
      if (evidence?.status === "loaded" && evidence.loadedIds.length > 0) {
        anomalies.push(
          "Evidence claimed items loaded for a waiting attempt above the threshold; ignored.",
        );
      }
      const waitingReason = `Attempt ${attempt.attemptId} still scored ${plan.score.display} (limit ${plan.limit}) and had to wait.`;
      for (const id of proposedIds) {
        recordItemNote(id, attempt.attemptId, "still-waiting", waitingReason);
      }
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: "waiting",
          scoreDisplay: plan.score.display,
          scoreLevel: plan.score.level,
          outcome: "still-waiting",
          countedAsCompletion: false,
          proposedIds: Object.freeze(proposedIds),
          leftOutIds: Object.freeze([]),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason: waitingReason,
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    // plan.status === "go-ahead"
    const proposedIds = plan.items.map((item) => item.id);
    const proposedIdSet = new Set(proposedIds);
    const leftOutIds = plan.leftOut.map((item) => item.id);

    for (const leftOut of plan.leftOut) {
      recordItemNote(
        leftOut.id,
        attempt.attemptId,
        "left-out",
        `Attempt ${attempt.attemptId}: ${leftOut.reason}`,
      );
    }

    if (evidence === undefined || evidence.status === "not-attempted") {
      const note =
        evidence?.status === "not-attempted" && nonblank(evidence.reason)
          ? evidence.reason
          : "No load evidence recorded; retry was only proposed.";
      for (const id of proposedIds) {
        recordItemNote(
          id,
          attempt.attemptId,
          "proposed-only",
          `Attempt ${attempt.attemptId}: ${note}`,
        );
      }
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: "go-ahead",
          scoreDisplay: plan.score.display,
          scoreLevel: plan.score.level,
          outcome: "proposed-only",
          countedAsCompletion: false,
          proposedIds: Object.freeze(proposedIds),
          leftOutIds: Object.freeze(leftOutIds),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason: note,
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    if (evidence.status === "failed") {
      if (evidence.loadedIds && evidence.loadedIds.length > 0) {
        anomalies.push(
          "Failed attempt included loadedIds; not counted as completion.",
        );
      }
      const failReason = `Attempt ${attempt.attemptId} failed to load: ${evidence.reason}`;
      for (const id of proposedIds) {
        recordItemNote(id, attempt.attemptId, "failed", failReason);
      }
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: "go-ahead",
          scoreDisplay: plan.score.display,
          scoreLevel: plan.score.level,
          outcome: "failed",
          countedAsCompletion: false,
          proposedIds: Object.freeze(proposedIds),
          leftOutIds: Object.freeze(leftOutIds),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason: evidence.reason,
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    // evidence.status === "loaded"
    const confirmedLoadedIds: string[] = [];
    const seenEvidenceIds = new Set<string>();
    for (const id of evidence.loadedIds) {
      if (seenEvidenceIds.has(id)) {
        anomalies.push(
          `Duplicate loaded id in evidence ignored: ${cleanText(id)}`,
        );
        continue;
      }
      seenEvidenceIds.add(id);
      if (!proposedIdSet.has(id)) {
        anomalies.push(
          `Evidence listed item not proposed by this retry: ${cleanText(id)}`,
        );
        continue;
      }
      if (!originalById.has(id)) {
        anomalies.push(
          `Evidence listed item not in original request: ${cleanText(id)}`,
        );
        continue;
      }
      confirmedLoadedIds.push(id);
    }

    if (confirmedLoadedIds.length === 0) {
      const emptyReason = nonblank(evidence.note)
        ? evidence.note
        : "Load evidence confirmed no proposed items loaded.";
      for (const id of proposedIds) {
        recordItemNote(
          id,
          attempt.attemptId,
          "proposed-only",
          `Attempt ${attempt.attemptId}: ${emptyReason}`,
        );
      }
      attemptSummaries.push(
        Object.freeze({
          attemptId: attempt.attemptId,
          at,
          planStatus: "go-ahead",
          scoreDisplay: plan.score.display,
          scoreLevel: plan.score.level,
          outcome: "no-items-loaded",
          countedAsCompletion: false,
          proposedIds: Object.freeze(proposedIds),
          leftOutIds: Object.freeze(leftOutIds),
          confirmedLoadedIds: Object.freeze([]),
          newlyLoadedIds: Object.freeze([]),
          alreadyLoadedIds: Object.freeze([]),
          reason: emptyReason,
          anomalies: Object.freeze(anomalies),
        }),
      );
      continue;
    }

    const newlyLoadedIds: string[] = [];
    const alreadyLoadedIds: string[] = [];
    const confirmedSet = new Set(confirmedLoadedIds);

    for (const id of confirmedLoadedIds) {
      const attempts = loadedInAttempts.get(id);
      if (attempts === undefined) {
        loadedInAttempts.set(id, [attempt.attemptId]);
        newlyLoadedIds.push(id);
      } else {
        attempts.push(attempt.attemptId);
        alreadyLoadedIds.push(id);
      }
    }

    for (const id of proposedIds) {
      if (!confirmedSet.has(id)) {
        recordItemNote(
          id,
          attempt.attemptId,
          "proposed-only",
          `Attempt ${attempt.attemptId} proposed this item, but load evidence did not confirm it loaded.`,
        );
      }
    }

    const outcome: RetryAttemptOutcome =
      confirmedLoadedIds.length === proposedIds.length
        ? "loaded"
        : "partially-loaded";
    completionAttemptCount += 1;

    attemptSummaries.push(
      Object.freeze({
        attemptId: attempt.attemptId,
        at,
        planStatus: "go-ahead",
        scoreDisplay: plan.score.display,
        scoreLevel: plan.score.level,
        outcome,
        countedAsCompletion: true,
        proposedIds: Object.freeze(proposedIds),
        leftOutIds: Object.freeze(leftOutIds),
        confirmedLoadedIds: Object.freeze(confirmedLoadedIds),
        newlyLoadedIds: Object.freeze(newlyLoadedIds),
        alreadyLoadedIds: Object.freeze(alreadyLoadedIds),
        reason: nonblank(evidence.note) ? evidence.note : null,
        anomalies: Object.freeze(anomalies),
      }),
    );
  }

  const loadedItems: LoadedOriginalItem[] = [];
  const remainingOmitted: OmittedOriginalItem[] = [];

  for (const item of originalRequested) {
    const duplicateName = isDuplicateName(item.name);
    const loadedAttempts = loadedInAttempts.get(item.id);
    if (loadedAttempts !== undefined && loadedAttempts.length > 0) {
      loadedItems.push(
        Object.freeze({
          id: item.id,
          name: item.name,
          kind: item.kind,
          tokens: item.tokens,
          duplicateName,
          firstLoadedAttemptId: loadedAttempts[0],
          loadedInAttemptIds: Object.freeze([...loadedAttempts]),
        }),
      );
    } else {
      const reasons = itemReasons.get(item.id)!;
      const effectiveReasons =
        reasons.length > 0
          ? reasons
          : ["Not loaded in any confirmed retry attempt."];
      remainingOmitted.push(
        Object.freeze({
          id: item.id,
          name: item.name,
          kind: item.kind,
          tokens: item.tokens,
          duplicateName,
          lastStatus: itemLastStatus.get(item.id)!,
          reasons: Object.freeze(effectiveReasons),
          attemptIds: Object.freeze([...itemAttemptIds.get(item.id)!]),
        }),
      );
    }
  }

  const allOriginalItemsLoaded = remainingOmitted.length === 0;
  const message = formatHistoryMessage({
    belt,
    originalWaitingRequest,
    originalWaitingRequestStillWaiting,
    attempts: attemptSummaries,
    loadedItems,
    remainingOmitted,
  });

  return Object.freeze({
    key,
    belt,
    originalWaitingRequest,
    originalWaitingRequestStillWaiting,
    originalRequested,
    attempts: Object.freeze(attemptSummaries),
    loadedItems: Object.freeze(loadedItems),
    remainingOmitted: Object.freeze(remainingOmitted),
    allOriginalItemsLoaded,
    completionAttemptCount,
    message,
  });
}

function formatHistoryMessage(parts: {
  belt: { id: string; name: string; version: string };
  originalWaitingRequest: WaitingRequest;
  originalWaitingRequestStillWaiting: boolean;
  attempts: readonly RetryAttemptSummary[];
  loadedItems: readonly LoadedOriginalItem[];
  remainingOmitted: readonly OmittedOriginalItem[];
}): string {
  const {
    belt,
    originalWaitingRequest,
    originalWaitingRequestStillWaiting,
    attempts,
    loadedItems,
    remainingOmitted,
  } = parts;
  const lines: string[] = [
    `${cleanText(belt.name)} (${cleanText(belt.id)} @ ${cleanText(belt.version)})`,
    originalWaitingRequestStillWaiting
      ? `Original request ${cleanText(originalWaitingRequest.id)} is still waiting for your answer.`
      : `Original request ${cleanText(originalWaitingRequest.id)} status: ${originalWaitingRequest.status}.`,
  ];

  if (attempts.length === 0) {
    lines.push("No smaller-load retry attempts were recorded.");
  } else {
    lines.push("Retry attempts:");
    for (const attempt of attempts) {
      const scorePart =
        attempt.scoreDisplay !== null ? ` (score ${attempt.scoreDisplay})` : "";
      const completionPart = attempt.countedAsCompletion
        ? `loaded ${attempt.newlyLoadedIds.length} new, ${attempt.alreadyLoadedIds.length} already loaded`
        : "not counted as completion";
      const reasonPart =
        attempt.reason !== null ? ` — ${cleanText(attempt.reason)}` : "";
      lines.push(
        `- ${cleanText(attempt.attemptId)}${scorePart}: ${attempt.outcome} (${completionPart})${reasonPart}`,
      );
      for (const anomaly of attempt.anomalies) {
        lines.push(`  note: ${cleanText(anomaly)}`);
      }
    }
  }

  if (loadedItems.length > 0) {
    lines.push("Confirmed loaded items:");
    for (const item of loadedItems) {
      const label = formatItemLabel(item.name, item.id, item.duplicateName);
      lines.push(
        `- ${label} (${item.tokens} tokens, first loaded in ${cleanText(item.firstLoadedAttemptId)})`,
      );
    }
  }

  if (remainingOmitted.length === 0) {
    lines.push("All original items have explicit load evidence.");
  } else {
    lines.push("Original items still omitted:");
    for (const item of remainingOmitted) {
      const label = formatItemLabel(item.name, item.id, item.duplicateName);
      const reasonText = item.reasons.map(cleanText).join("; ");
      lines.push(`- ${label} (${item.tokens} tokens): ${reasonText}`);
    }
  }

  return lines.join("\n");
}

/**
 * Summarize successive smaller-load retry attempts for one or more belt versions.
 *
 * Histories are strictly isolated by `(belt.id, belt.version)`. Unsuccessful,
 * refused, still-waiting, mismatched, or merely proposed attempts are never
 * counted as completion. Original waiting requests are preserved as frozen
 * read-only snapshots.
 */
export function summarizeRetryOmissionChronology(
  histories: readonly RetryOmissionHistoryInput[],
): RetryOmissionChronologySummary {
  if (!Array.isArray(histories)) {
    throw new TypeError("histories must be an array");
  }

  const seenKeys = new Set<string>();
  const summarized: RetryOmissionHistory[] = [];
  for (const input of histories) {
    const summary = summarizeHistory(input);
    if (seenKeys.has(summary.key)) {
      throw new TypeError(
        `Duplicate belt version history: ${cleanText(summary.belt.id)} @ ${cleanText(summary.belt.version)}`,
      );
    }
    seenKeys.add(summary.key);
    summarized.push(summary);
  }

  summarized.sort((a, b) => {
    const byId = compareCodeUnits(a.belt.id, b.belt.id);
    if (byId !== 0) return byId;
    return compareCodeUnits(a.belt.version, b.belt.version);
  });

  const frozenHistories = Object.freeze(summarized);
  const message =
    frozenHistories.length === 0
      ? "No retry histories to summarize."
      : frozenHistories.map((history) => history.message).join("\n\n");

  return Object.freeze({ histories: frozenHistories, message });
}
