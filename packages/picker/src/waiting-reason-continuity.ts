/** Read-only continuity view for unanswered queue questions across versions. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { OPEN_PENDING_REQUEST_ACTION } from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WaitingReasonContinuityEntry = {
  readonly request: WaitingRequest;
  /** One-based position of the distinct request time within the group. */
  readonly requestOrder: number;
  readonly askedAtMs: number;
  readonly isMostRecentlyRequested: boolean;
  readonly tiesLatestTimestamp: boolean;
  readonly predatesMostRecentlyRequested: boolean;
  readonly label: string;
};

export type WaitingReasonContinuityGroup = {
  readonly itemId: string;
  readonly itemName: string;
  readonly operation: WaitingRequest["operation"];
  readonly entries: readonly WaitingReasonContinuityEntry[];
  readonly mostRecentlyRequestedVersions: readonly string[];
  readonly latestAskedAt: string;
  readonly tiesLatestTimestamp: boolean;
  readonly earlierCount: number;
  readonly countsByKind: Readonly<Record<WaitingRequest["kind"], number>>;
};

export type WaitingQuestionChangeOutcome =
  "disappeared" | "approved" | "refused";

export type WaitingQuestionChange = {
  readonly request: WaitingRequest;
  readonly outcome: WaitingQuestionChangeOutcome;
  readonly message: string;
};

export type WaitingReasonContinuity = {
  readonly groups: readonly WaitingReasonContinuityGroup[];
  readonly totalWaiting: number;
  readonly totalEarlier: number;
  readonly noLongerWaiting: readonly WaitingQuestionChange[];
  readonly disappearedAfterReopen: readonly WaitingQuestionChange[];
};

const REQUEST_KEYS = new Set<string>([
  "kind",
  "itemId",
  "itemName",
  "version",
  "operation",
  "reason",
  "id",
  "askedAt",
  "status",
  "answeredAt",
]);

const KINDS = new Set<string>(["approval", "score", "flagged"]);
const OPERATIONS = new Set<string>(["download", "load"]);
const STATUSES = new Set<string>(["waiting", "approved", "refused"]);

const UNSAFE_TEXT_PATTERN =
  /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value
    .replace(/[\t-\r\u0085\u2028\u2029]+/gu, " ")
    .replace(UNSAFE_TEXT_PATTERN, "");
}

// Follow waiting-belt-progress for exact keys. Escape literal backslashes too,
// so a typed escape stays distinct from the character it represents.
const RTL_TEXT =
  /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

function displayIdentifier(value: string): string {
  const toEscape =
    RTL_TEXT.test(value) || value !== value.normalize("NFC")
      ? /[\\\p{White_Space}\p{Cc}\P{ASCII}]/gu
      : /[\\\p{White_Space}\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu;
  return value.replace(toEscape, (character) =>
    character === "\\"
      ? "\\\\"
      : `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseIsoTimestamp(value: unknown): number | null {
  if (!isNonblank(value)) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString() === value ? parsed : null;
}

function validateSnapshot(
  snapshot: readonly WaitingRequest[],
  name: string,
): { request: WaitingRequest; askedAtMs: number }[] {
  if (!Array.isArray(snapshot)) {
    throw new TypeError(`${name} snapshot must be an array`);
  }
  const seenIds = new Set<string>();
  const validated: { request: WaitingRequest; askedAtMs: number }[] = [];
  for (const entry of snapshot) {
    if (!isPlainObject(entry)) {
      throw new TypeError(`${name} snapshot contains a malformed request`);
    }
    const keys = Object.keys(entry);
    if (
      keys.length !== REQUEST_KEYS.size ||
      keys.some((key) => !REQUEST_KEYS.has(key))
    ) {
      throw new TypeError(`${name} snapshot contains invalid request fields`);
    }
    const askedAtMs = parseIsoTimestamp(entry.askedAt);
    if (
      !KINDS.has(entry.kind as string) ||
      !OPERATIONS.has(entry.operation as string) ||
      !STATUSES.has(entry.status as string) ||
      !isNonblank(entry.id) ||
      !isNonblank(entry.itemId) ||
      !isNonblank(entry.itemName) ||
      !isNonblank(entry.version) ||
      !isNonblank(entry.reason) ||
      askedAtMs === null ||
      (entry.answeredAt !== null &&
        parseIsoTimestamp(entry.answeredAt) === null)
    ) {
      throw new TypeError(`${name} snapshot contains a malformed request`);
    }
    if (seenIds.has(entry.id)) {
      throw new TypeError(`${name} snapshot contains duplicate request IDs`);
    }
    seenIds.add(entry.id);
    validated.push({
      request: Object.freeze({
        kind: entry.kind as WaitingRequest["kind"],
        itemId: entry.itemId,
        itemName: entry.itemName,
        version: entry.version,
        operation: entry.operation as WaitingRequest["operation"],
        reason: entry.reason,
        id: entry.id,
        askedAt: entry.askedAt as string,
        status: entry.status as WaitingRequest["status"],
        answeredAt: entry.answeredAt as string | null,
      }),
      askedAtMs,
    });
  }
  return validated;
}

function kindLabel(kind: WaitingRequest["kind"]): string {
  switch (kind) {
    case "approval":
      return "Approval question";
    case "score":
      return "Score question";
    case "flagged":
      return "Flagged item question";
  }
}

function operationLabel(operation: WaitingRequest["operation"]): string {
  return operation === "download" ? "Download" : "Load";
}

function groupKey(
  itemId: string,
  operation: WaitingRequest["operation"],
): string {
  return JSON.stringify([itemId, operation]);
}

function questionKey(request: WaitingRequest): string {
  // Only waiting requests survive a reopen, so a later question can reuse an ID.
  return JSON.stringify([
    request.id,
    request.kind,
    request.itemId,
    request.version,
    request.operation,
    request.askedAt,
  ]);
}

function entryLabel(isMostRecentlyRequested: boolean, tied: boolean): string {
  if (isMostRecentlyRequested) {
    return tied
      ? "Tied for most recently requested time (does not mean newest release)"
      : "Most recently requested version (does not mean newest release)";
  }
  return tied
    ? "Earlier unanswered question (tied with another request at this time)"
    : "Earlier unanswered question (predates most recently requested)";
}

function changeMessage(
  request: WaitingRequest,
  outcome: WaitingQuestionChangeOutcome,
): string {
  const kind = kindLabel(request.kind);
  const op = operationLabel(request.operation).toLowerCase();
  const itemId = displayIdentifier(request.itemId);
  const version = displayIdentifier(request.version);
  const id = displayIdentifier(request.id);
  const askedAt = cleanText(request.askedAt);
  const question = `${kind} for ${op} of ${itemId} version ${version} (request ${id}, asked at ${askedAt})`;
  if (outcome === "disappeared") {
    return `${question} is no longer present after reopen; outcome unknown (not treated as approved or dismissed).`;
  }
  return `${question} is now marked ${outcome}.`;
}

/**
 * Group unanswered waiting requests by exact itemId and operation in request
 * order, preserving every unanswered entry and optionally noting earlier
 * waiting questions that disappeared or changed after reopen.
 *
 * This function is read-only and performs no loading, dismissal, approval, or
 * permission changes.
 */
export function buildWaitingReasonContinuity(
  current: readonly WaitingRequest[],
  options?: { readonly previous?: readonly WaitingRequest[] },
): WaitingReasonContinuity {
  const currentEntries = validateSnapshot(current, "Current");
  const previousEntries =
    options?.previous === undefined
      ? undefined
      : validateSnapshot(options.previous, "Previous");

  const grouped = new Map<
    string,
    {
      itemId: string;
      itemName: string;
      operation: WaitingRequest["operation"];
      items: { request: WaitingRequest; askedAtMs: number }[];
    }
  >();

  for (const item of currentEntries) {
    if (item.request.status !== "waiting") continue;
    const key = groupKey(item.request.itemId, item.request.operation);
    let bucket = grouped.get(key);
    if (bucket === undefined) {
      bucket = {
        itemId: item.request.itemId,
        itemName: item.request.itemName,
        operation: item.request.operation,
        items: [],
      };
      grouped.set(key, bucket);
    }
    bucket.items.push(item);
  }

  const groups: WaitingReasonContinuityGroup[] = [];
  let totalWaiting = 0;
  let totalEarlier = 0;

  for (const bucket of grouped.values()) {
    const ordered = [...bucket.items].sort(
      (left, right) =>
        left.askedAtMs - right.askedAtMs ||
        compareCodeUnits(left.request.id, right.request.id),
    );
    const latestItem = ordered[ordered.length - 1]!;
    const latestAskedAtMs = latestItem.askedAtMs;
    const latestAskedAt = latestItem.request.askedAt;

    const latestVersionSet = new Set<string>();
    const counts = { approval: 0, score: 0, flagged: 0 };
    let earlierCount = 0;
    let requestOrder = 0;

    const entries: WaitingReasonContinuityEntry[] = ordered.map(
      (item, index) => {
        counts[item.request.kind] += 1;
        // IDs stabilize display within a tie but cannot establish chronology.
        const tiesPrevious = ordered[index - 1]?.askedAtMs === item.askedAtMs;
        const tied =
          tiesPrevious || ordered[index + 1]?.askedAtMs === item.askedAtMs;
        if (!tiesPrevious) requestOrder += 1;

        const isMostRecentlyRequested = item.askedAtMs === latestAskedAtMs;
        if (isMostRecentlyRequested) latestVersionSet.add(item.request.version);
        else earlierCount += 1;
        return Object.freeze({
          request: item.request,
          requestOrder,
          askedAtMs: item.askedAtMs,
          isMostRecentlyRequested,
          tiesLatestTimestamp: isMostRecentlyRequested && tied,
          predatesMostRecentlyRequested: !isMostRecentlyRequested,
          label: entryLabel(isMostRecentlyRequested, tied),
        });
      },
    );

    const mostRecentlyRequestedVersions = Object.freeze(
      [...latestVersionSet].sort(compareCodeUnits),
    );
    totalWaiting += entries.length;
    totalEarlier += earlierCount;

    groups.push(
      Object.freeze({
        itemId: bucket.itemId,
        itemName: bucket.itemName,
        operation: bucket.operation,
        entries: Object.freeze(entries),
        mostRecentlyRequestedVersions,
        latestAskedAt,
        tiesLatestTimestamp: entries[entries.length - 1]!.tiesLatestTimestamp,
        earlierCount,
        countsByKind: Object.freeze(counts),
      }),
    );
  }

  groups.sort(
    (left, right) =>
      compareCodeUnits(left.itemId, right.itemId) ||
      compareCodeUnits(left.operation, right.operation),
  );

  const noLongerWaiting: WaitingQuestionChange[] = [];
  const disappearedAfterReopen: WaitingQuestionChange[] = [];

  if (previousEntries !== undefined) {
    const currentByQuestion = new Map<string, WaitingRequest>();
    for (const item of currentEntries) {
      currentByQuestion.set(questionKey(item.request), item.request);
    }
    const previousWaiting = previousEntries
      .filter((item) => item.request.status === "waiting")
      .sort(
        (left, right) =>
          left.askedAtMs - right.askedAtMs ||
          compareCodeUnits(left.request.id, right.request.id),
      );
    for (const prev of previousWaiting) {
      const latest = currentByQuestion.get(questionKey(prev.request));
      if (latest?.status === "waiting") continue;
      const outcome = latest?.status ?? "disappeared";
      const request = latest ?? prev.request;
      const change = Object.freeze({
        request,
        outcome,
        message: changeMessage(request, outcome),
      });
      noLongerWaiting.push(change);
      if (outcome === "disappeared") disappearedAfterReopen.push(change);
    }
  }

  return Object.freeze({
    groups: Object.freeze(groups),
    totalWaiting,
    totalEarlier,
    noLongerWaiting: Object.freeze(noLongerWaiting),
    disappearedAfterReopen: Object.freeze(disappearedAfterReopen),
  });
}

function canSubmitRequestId(id: string): boolean {
  // UTF-8 replaces lone surrogates. HTML replaces NUL and can normalize
  // line breaks during parsing or form submission.
  return !/[\p{Cs}\0\r\n]/u.test(id);
}

function renderEntryNode(entry: WaitingReasonContinuityEntry): ViewNode {
  const { request } = entry;
  const id = displayIdentifier(request.id);
  return el(
    "li",
    { value: String(entry.requestOrder) },
    el(
      "p",
      {},
      `${kindLabel(request.kind)} · Version ${displayIdentifier(request.version)} · ${entry.label}`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Request ID"),
      el("dd", {}, id),
      el("dt", {}, "Question type"),
      el("dd", {}, kindLabel(request.kind)),
      el("dt", {}, "Requested at"),
      el("dd", {}, cleanText(request.askedAt)),
      el("dt", {}, "Reason"),
      el("dd", {}, cleanText(request.reason)),
    ),
    canSubmitRequestId(request.id)
      ? actionForm(
          OPEN_PENDING_REQUEST_ACTION,
          { requestId: request.id },
          el(
            "button",
            { type: "submit" },
            `Open ${kindLabel(request.kind).toLowerCase()} ${id}`,
          ),
        )
      : el(
          "p",
          {},
          "Open is unavailable because the form could change this request ID.",
        ),
  );
}

/**
 * Render waiting-reason continuity as a read-only PickerView.
 * Never approves, dismisses, changes permissions, or loads items.
 */
export function waitingReasonContinuityView(
  continuity: WaitingReasonContinuity,
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, "Unanswered waiting questions by item and operation"),
    el(
      "p",
      {},
      "This view is read-only. Every unanswered entry stays waiting until a person answers. The most recently requested version is not claimed to be the newest release. No request is dismissed, approved, or loaded automatically.",
    ),
  ];

  if (continuity.groups.length === 0) {
    body.push(el("p", {}, "No unanswered waiting questions in this snapshot."));
  } else {
    for (const group of continuity.groups) {
      const op = operationLabel(group.operation);
      const versions = group.mostRecentlyRequestedVersions
        .map(displayIdentifier)
        .join(", ");
      const latestText = group.tiesLatestTimestamp
        ? `Tied for most recently requested time (${cleanText(group.latestAskedAt)}): ${versions} — does not mean newest release.`
        : `Most recently requested version: ${versions} at ${cleanText(group.latestAskedAt)} — does not mean newest release.`;
      body.push(
        el(
          "section",
          {},
          el(
            "h3",
            {},
            `${cleanText(group.itemName)} (${displayIdentifier(group.itemId)}) · ${op}`,
          ),
          el("p", {}, latestText),
          el(
            "p",
            {},
            `${group.entries.length} unanswered (${group.earlierCount} earlier): ${group.countsByKind.approval} approval, ${group.countsByKind.score} score, ${group.countsByKind.flagged} flagged.`,
          ),
          el("ol", {}, ...group.entries.map(renderEntryNode)),
        ),
      );
    }
  }

  if (continuity.noLongerWaiting.length > 0) {
    body.push(
      el(
        "h3",
        {},
        `Earlier questions no longer waiting after reopen (${continuity.noLongerWaiting.length})`,
      ),
      el(
        "p",
        {},
        "A missing entry is never treated as approved or automatically dismissed.",
      ),
      el(
        "ul",
        {},
        ...continuity.noLongerWaiting.map((change) =>
          el("li", {}, cleanText(change.message)),
        ),
      ),
    );
  }

  const announcement = `Waiting question continuity: ${continuity.totalWaiting} unanswered across ${continuity.groups.length} item and operation groups, ${continuity.totalEarlier} earlier, ${continuity.disappearedAfterReopen.length} disappeared after reopen.`;
  return {
    title: "Waiting question continuity",
    body,
    announcement,
  };
}
