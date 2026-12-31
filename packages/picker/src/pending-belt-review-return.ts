/** Reopen one waiting belt review without answering or consuming the request. */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { WaitingRequest } from "../../core/src/waiting-requests.ts";
import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";
import {
  BELT_REVIEW_APPROVE_ACTION,
  BELT_REVIEW_CANCEL_ACTION,
  beltReviewActionMap,
  type BeltReviewActionResult,
} from "./belt-review-action-loop.ts";
import { BACK_TO_PENDING_REQUESTS_ACTION } from "./pending-selection-return.ts";
import {
  OPEN_PENDING_REQUEST_ACTION,
  createReopenedPendingNavigation,
  type AsyncWaitingRequestReader,
  type ReopenedPendingSelection,
} from "./reopened-pending-navigation.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
} from "./picker-view.ts";

export type PendingBeltReviewReader = (
  request: Readonly<WaitingRequest>,
) => Promise<ApprovalRequest | null | undefined>;

export type PendingBeltReviewResult =
  | Exclude<ReopenedPendingSelection, { status: "open" }>
  | { status: "details-unavailable"; message: string; view: PickerView }
  | { status: "review"; request: Readonly<WaitingRequest>; view: PickerView }
  | (Extract<BeltReviewActionResult, { status: "proposed" }> & {
      view: PickerView;
    });

type ShownReview = {
  request: WaitingRequest;
  details: ApprovalRequest;
  revision: string;
};

const unavailable =
  "Review details are unavailable. To try again, select the same request. You can also choose another request. No answer was recorded.";
const changed =
  "The request changed. Choose a waiting request to review. No answer was recorded.";
const returned = "Returned to pending requests without answering.";

// One transition may both check a selection and render the list. Use the
// same queue read for both, and a new one after any asynchronous detail read.
function queueSnapshot(queue: AsyncWaitingRequestReader) {
  let snapshot: readonly WaitingRequest[] | undefined;
  return createReopenedPendingNavigation({
    async list() {
      if (snapshot) return snapshot;
      const entries = await queue.list();
      const ids = new Set<string>();
      for (const entry of entries) {
        if (
          ids.has(entry.id) ||
          (entry.status === "waiting" && entry.answeredAt !== null)
        ) {
          throw new TypeError("Inconsistent waiting requests");
        }
        ids.add(entry.id);
      }
      snapshot = entries;
      return snapshot;
    },
  });
}

function validOrigin({ kind, origin }: ApprovalItem): boolean {
  if (origin === undefined) return true;
  if (origin === null || Array.isArray(origin) || origin.kind !== kind)
    return false;
  return origin.kind === "skill"
    ? typeof origin.repo === "string" && typeof origin.path === "string"
    : typeof origin.server === "string";
}

async function matchingDetails(
  request: WaitingRequest,
  readReview: PendingBeltReviewReader,
): Promise<ApprovalRequest | null> {
  if (request.kind !== "approval") return null;
  try {
    const details = structuredClone(await readReview(request));
    if (
      !details ||
      details.requestId !== request.id ||
      details.belt !== request.itemName ||
      !Array.isArray(details.items) ||
      details.items.length === 0
    )
      return null;

    const ids = new Set<string>();
    for (const item of details.items) {
      if (
        !item ||
        ids.has(item.id) ||
        ![item.id, item.name, item.version].every(
          (value) => typeof value === "string" && value.trim(),
        ) ||
        (item.kind !== "skill" && item.kind !== "tool") ||
        !validOrigin(item) ||
        (item.provider !== null && typeof item.provider !== "string") ||
        typeof item.trust !== "string" ||
        !Array.isArray(item.flags) ||
        !item.flags.every((flag: unknown) => typeof flag === "string") ||
        typeof item.decision?.reason !== "string" ||
        ![
          "approval-required",
          "allowed",
          "soft-warning",
          "paused",
          "unverified",
        ].includes(item.decision.outcome)
      )
        return null;
      ids.add(item.id);
    }
    return details;
  } catch {
    return null;
  }
}

function backForm() {
  return actionForm(
    BACK_TO_PENDING_REQUESTS_ACTION,
    {},
    el("button", { type: "submit" }, "Back to pending requests"),
  );
}

function single(values: ActionValues, key: string): string | undefined {
  const field = values && Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(field) && field.length === 1 ? field[0] : undefined;
}

function selection(request: WaitingRequest): ActionValues {
  return { action: [OPEN_PENDING_REQUEST_ACTION], requestId: [request.id] };
}

function reviewView(request: WaitingRequest, view: PickerView): PickerView {
  const context =
    `Waiting to ${request.operation} ${request.itemName} ${request.version}. ${request.reason}`.replace(
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
      "",
    );
  return {
    ...view,
    body: [
      el("p", {}, context),
      el(
        "p",
        {},
        "The approval button only proposes answers. Leaving this review keeps the request unanswered.",
      ),
      ...view.body,
      backForm(),
    ],
    announcement: [context, view.announcement].filter(Boolean).join(" "),
  };
}

/**
 * Use one controller per picker. Only the displayed review can yield a proposal.
 * The caller supplies details keyed by the waiting request ID and belt name.
 */
export function createPendingBeltReviewReturn(
  queue: AsyncWaitingRequestReader,
  readReview: PendingBeltReviewReader,
) {
  if (typeof queue?.list !== "function" || typeof readReview !== "function")
    throw new TypeError(
      "A pending queue reader and a review reader are required",
    );
  let shown: ShownReview | undefined;
  let generation = 0;

  async function open(): Promise<PendingBeltReviewResult> {
    generation++;
    shown = undefined;
    return queueSnapshot(queue).open();
  }

  async function select(
    values: ActionValues,
  ): Promise<PendingBeltReviewResult> {
    // Leaving or opening another review invalidates any in-flight submission.
    const turn = ++generation;
    const navigation = queueSnapshot(queue);
    const previous = shown;
    shown = undefined;
    const action = single(values, "action");
    if (
      action === BACK_TO_PENDING_REQUESTS_ACTION ||
      action === BELT_REVIEW_CANCEL_ACTION
    ) {
      if (previous) {
        const current = await navigation.select(selection(previous.request));
        if (current.status !== "open") return current;
      }
      if (previous && action === BELT_REVIEW_CANCEL_ACTION) {
        const review = beltReviewActionMap(() => previous.details);
        const result = review.actions[action](values);
        if (result.status === "cancelled")
          return navigation.open(result.message);
      }
      return navigation.open(returned);
    }

    const submitting = action === BELT_REVIEW_APPROVE_ACTION;
    if (
      submitting &&
      (!previous || single(values, "request") !== previous.request.id)
    ) {
      return navigation.open(changed);
    }

    const post = submitting ? structuredClone(values) : undefined;
    const selected = await navigation.select(
      submitting && previous ? selection(previous.request) : values,
    );
    if (selected.status !== "open") return selected;
    const { request } = selected;
    if (
      turn !== generation ||
      (submitting && !isDeepStrictEqual(previous?.request, request))
    ) {
      return navigation.open(changed);
    }

    const details = await matchingDetails(request, readReview);
    // Another window may have handled this request while details were loading.
    const latest = queueSnapshot(queue);
    const current = await latest.select(selection(request));
    if (current.status !== "open") return current;
    if (turn !== generation || !isDeepStrictEqual(current.request, request)) {
      return latest.open(changed);
    }
    if (!details) {
      const message =
        request.kind === "approval"
          ? unavailable
          : "This question has no belt approval review. It remains unanswered.";
      const list = await latest.open(message);
      if (list.status === "unavailable") return list;
      return {
        status: "details-unavailable",
        message,
        view: list.view,
      };
    }

    // Item IDs and versions can stay the same when displayed flags change.
    const revision = randomUUID();
    const review = beltReviewActionMap(
      () => details,
      [el("input", { type: "hidden", name: "revision", value: revision })],
    );
    let view: PickerView;
    if (
      post &&
      previous &&
      single(post, "revision") === previous.revision &&
      isDeepStrictEqual(previous.details, details) &&
      Array.isArray(post.item) &&
      post.item.length > 0
    ) {
      const result = review.actions[BELT_REVIEW_APPROVE_ACTION](post);
      if (result.status === "proposed") {
        const message = "Answers proposed for review. No answer was recorded.";
        return {
          ...result,
          view: {
            title: "Proposed answers",
            body: [el("p", {}, message), backForm()],
            announcement: message,
          },
        };
      }
      view = result.status === "refreshed" ? result.view : review.view();
    } else {
      view = review.view();
      if (post) {
        const message =
          "Check the current items again before proposing answers.";
        view = {
          ...view,
          body: [el("p", {}, message), ...view.body],
          announcement: message,
        };
      }
    }
    shown = { request, details, revision };
    return { status: "review", request, view: reviewView(request, view) };
  }

  return {
    open,
    select,
    returnToList: () => select({ action: [BACK_TO_PENDING_REQUESTS_ACTION] }),
  };
}
