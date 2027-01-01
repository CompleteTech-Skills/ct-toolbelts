/** Compare two pending queue snapshots and render a read-only catch-up view. */

import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import { OPEN_PENDING_REQUEST_ACTION } from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type PendingQueueChangeSummary = {
  newlyWaiting: readonly WaitingRequest[];
  stillWaiting: readonly WaitingRequest[];
  noLongerWaiting: readonly {
    request: WaitingRequest;
    outcome: "refused" | "approved" | "disappeared";
  }[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function kindLabel(kind: WaitingRequest["kind"]): string {
  switch (kind) {
    case "approval":
      return "Approval";
    case "score":
      return "Score question";
    case "flagged":
      return "Flagged item";
  }
}

function snapshotById(
  snapshot: readonly WaitingRequest[],
  name: string,
): Map<string, WaitingRequest> {
  if (!Array.isArray(snapshot)) {
    throw new TypeError(`${name} snapshot must be an array`);
  }
  const entries = new Map<string, WaitingRequest>();
  for (const entry of snapshot) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      entry.id.trim().length === 0 ||
      !["approval", "score", "flagged"].includes(entry.kind) ||
      !["download", "load"].includes(entry.operation) ||
      !["waiting", "approved", "refused"].includes(entry.status) ||
      typeof entry.itemId !== "string" ||
      typeof entry.itemName !== "string" ||
      typeof entry.version !== "string" ||
      typeof entry.askedAt !== "string" ||
      entry.askedAt.trim().length === 0
    ) {
      throw new TypeError(`${name} snapshot contains a malformed request`);
    }
    if (entries.has(entry.id)) {
      throw new TypeError(`${name} snapshot contains duplicate request IDs`);
    }
    entries.set(entry.id, Object.freeze({ ...entry }));
  }
  return entries;
}

function sameQuestion(left: WaitingRequest, right: WaitingRequest): boolean {
  return (
    left.id === right.id &&
    left.kind === right.kind &&
    left.itemId === right.itemId &&
    left.operation === right.operation &&
    left.version === right.version &&
    left.askedAt === right.askedAt
  );
}

/** Compare by request identity so a reused ID for a different question is treated as separate. */
export function summarizePendingQueueChanges(
  previous: readonly WaitingRequest[],
  current: readonly WaitingRequest[],
): PendingQueueChangeSummary {
  const before = snapshotById(previous, "Previous");
  const after = snapshotById(current, "Current");
  const newlyWaiting: WaitingRequest[] = [];
  const stillWaiting: WaitingRequest[] = [];
  const noLongerWaiting: PendingQueueChangeSummary["noLongerWaiting"][number][] =
    [];

  for (const request of after.values()) {
    if (request.status !== "waiting") continue;
    const old = before.get(request.id);
    if (old?.status === "waiting" && sameQuestion(old, request)) {
      stillWaiting.push(request);
    } else {
      newlyWaiting.push(request);
    }
  }

  for (const request of before.values()) {
    if (request.status !== "waiting") continue;
    const latest = after.get(request.id);
    const matched =
      latest && sameQuestion(request, latest) ? latest : undefined;
    if (matched?.status === "waiting") continue;
    const outcome =
      matched?.status === "refused"
        ? "refused"
        : matched?.status === "approved"
          ? "approved"
          : "disappeared";
    noLongerWaiting.push({ request: matched ?? request, outcome });
  }

  return Object.freeze({
    newlyWaiting: Object.freeze(newlyWaiting),
    stillWaiting: Object.freeze(stillWaiting),
    noLongerWaiting: Object.freeze(noLongerWaiting),
  });
}

function currentRequestRow(request: WaitingRequest): ViewNode {
  const kind = cleanText(kindLabel(request.kind));
  const operation = cleanText(request.operation);
  const item = cleanText(request.itemName);
  const itemId = cleanText(request.itemId);
  const version = cleanText(request.version);
  return el(
    "li",
    {},
    el("p", {}, `${kind} · ${operation} · ${item} (${itemId}) · ${version}`),
    actionForm(
      OPEN_PENDING_REQUEST_ACTION,
      { requestId: request.id },
      el(
        "button",
        { type: "submit" },
        `Open ${kind.toLowerCase()} request for ${item} ${version}`,
      ),
    ),
  );
}

/** Render the comparison with links into the existing read-only pending flow. */
export function pendingQueueChangeSummaryView(
  summary: PendingQueueChangeSummary,
): PickerView {
  const body: ViewNode[] = [
    el("h2", {}, "Pending request changes"),
    el(
      "p",
      {},
      "This comparison is read-only. A request missing from the queue is not treated as approved.",
    ),
  ];
  const sections: [string, readonly WaitingRequest[]][] = [
    ["Newly waiting", summary.newlyWaiting],
    ["Still waiting", summary.stillWaiting],
  ];
  for (const [label, requests] of sections) {
    body.push(el("h3", {}, `${label} (${requests.length})`));
    body.push(
      requests.length === 0
        ? el("p", {}, `No ${label.toLowerCase()} requests.`)
        : el("ul", {}, ...requests.map(currentRequestRow)),
    );
  }
  body.push(
    el("h3", {}, `No longer waiting (${summary.noLongerWaiting.length})`),
  );
  body.push(
    summary.noLongerWaiting.length === 0
      ? el("p", {}, "No requests stopped waiting.")
      : el(
          "ul",
          {},
          ...summary.noLongerWaiting.map(({ request, outcome }) =>
            el(
              "li",
              {},
              `${cleanText(kindLabel(request.kind))} · ${cleanText(request.operation)} · ${cleanText(request.itemName)} (${cleanText(request.itemId)}) · ${cleanText(request.version)} — ${outcome === "refused" ? "refusal recorded" : outcome === "approved" ? "approval recorded" : "no longer present; outcome unknown"}`,
            ),
          ),
        ),
  );
  const announcement = `Pending request changes: ${summary.newlyWaiting.length} newly waiting, ${summary.stillWaiting.length} still waiting, ${summary.noLongerWaiting.length} no longer waiting.`;
  return { title: "Pending request changes", body, announcement };
}
