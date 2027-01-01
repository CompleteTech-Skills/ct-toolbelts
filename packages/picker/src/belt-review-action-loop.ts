/** Read-only action handlers for one current belt approval review. */

import {
  beltApprovalView,
  readBeltApproval,
  sortForApproval,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BELT_REVIEW_APPROVE_ACTION = "approve-belt";
export const BELT_REVIEW_CANCEL_ACTION = "refuse-belt";

export type BeltReviewActionResult =
  | {
      readonly status: "proposed";
      readonly requestId: string;
      readonly belt: string;
      readonly answers: readonly {
        readonly id: string;
        readonly version: string;
      }[];
    }
  | {
      readonly status: "cancelled";
      readonly message: string;
    }
  | {
      readonly status: "refreshed";
      readonly message: string;
      readonly needsAttention: readonly {
        readonly id: string;
        readonly name: string;
        readonly provider: string | null;
        readonly version: string;
      }[];
      readonly view: PickerView;
    };

export type BeltReviewActionMap = {
  readonly view: () => PickerView;
  readonly actions: Readonly<
    Record<
      "approve-belt" | "refuse-belt",
      (values: ActionValues) => BeltReviewActionResult
    >
  >;
};

function singleAction(values: ActionValues, expected: string): boolean {
  return (
    values !== null &&
    typeof values === "object" &&
    !Array.isArray(values) &&
    Array.isArray(values.action) &&
    values.action.length === 1 &&
    values.action[0] === expected
  );
}

function attentionNodes(request: ApprovalRequest): ViewNode[] {
  const ask = sortForApproval(request.items).ask;
  if (ask.length === 0) {
    return [el("p", {}, "No items currently need approval.")];
  }
  return [
    el("p", {}, "Items still needing attention:"),
    el(
      "ul",
      {},
      ...ask.map((item) =>
        el(
          "li",
          {},
          `${item.name} — ${item.provider ?? "Provider not known"} — ${item.version}`,
        ),
      ),
    ),
  ];
}

/**
 * Compose the provider grouped view and strict answer reader with a supplier
 * that returns the latest request snapshot for this one review.
 */
export function beltReviewActionMap(
  currentRequest: () => ApprovalRequest,
  choices: readonly ViewNode[] = [],
): BeltReviewActionMap {
  const view = () => beltApprovalView(currentRequest(), choices);

  const approve = (values: ActionValues): BeltReviewActionResult => {
    const current = currentRequest();
    const read = singleAction(values, BELT_REVIEW_APPROVE_ACTION)
      ? readBeltApproval(values, current)
      : {
          ok: false as const,
          message: "The review changed and must be read again.",
        };
    if (read.ok) {
      return {
        status: "proposed",
        requestId: current.requestId,
        belt: current.belt,
        answers: read.approved,
      };
    }

    const needsAttention = sortForApproval(current.items).ask.map((item) => ({
      id: item.id,
      name: item.name,
      provider: item.provider,
      version: item.version,
    }));
    const message =
      needsAttention.length === 0
        ? "The review changed. No items currently need approval."
        : `${read.message} ${needsAttention.length} item${needsAttention.length === 1 ? "" : "s"} still need${needsAttention.length === 1 ? "s" : ""} attention.`;
    const base = beltApprovalView(current, choices);
    return {
      status: "refreshed",
      message,
      needsAttention,
      view: {
        title: base.title,
        body: [el("p", {}, message), ...attentionNodes(current), ...base.body],
        announcement: message,
      },
    };
  };

  const cancel = (values: ActionValues): BeltReviewActionResult => {
    if (!singleAction(values, BELT_REVIEW_CANCEL_ACTION)) {
      const current = currentRequest();
      const message = "The review changed and must be read again.";
      return {
        status: "refreshed",
        message,
        needsAttention: sortForApproval(current.items).ask.map((item) => ({
          id: item.id,
          name: item.name,
          provider: item.provider,
          version: item.version,
        })),
        view: beltApprovalView(current, choices),
      };
    }
    return {
      status: "cancelled",
      message: "Closed without proposing answers.",
    };
  };

  return {
    view,
    actions: {
      [BELT_REVIEW_APPROVE_ACTION]: approve,
      [BELT_REVIEW_CANCEL_ACTION]: cancel,
    },
  };
}
