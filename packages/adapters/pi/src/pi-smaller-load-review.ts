import {
  planWaitingLoadRetry,
  type WaitingLoadRetryInput,
} from "../../../core/src/waiting-load-retry.ts";
import type { RequestedItem } from "../../../core/src/smaller-load.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export const SHOW_FULL_REQUEST_ACTION = "show-full-request";
export const SHOW_SMALLER_LOAD_ACTION = "show-smaller-load";
export const RETURN_TO_PENDING_REQUEST_ACTION = "return-to-pending-request";

export type PiSmallerLoadReviewIntent =
  | {
      type: "return-to-pending-request";
      requestId: string;
    }
  | { type: "close" };

export type PiSmallerLoadReviewInput = Omit<
  WaitingLoadRetryInput,
  "chosenIds" | "pendingRequestId"
> & {
  pendingRequestId: string;
  chosenIds: readonly string[];
};

export type PiSmallerLoadReview = {
  render(width: number): string[];
  handleInput(data: string): void;
  view(): ScreenView;
  actions(): readonly ScreenAction[];
};

type ReviewPage = "full" | "smaller";

function clean(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function ordered(items: readonly RequestedItem[]): RequestedItem[] {
  return items
    .map((item) => ({ ...item }))
    .sort(
      (a, b) => b.tokens - a.tokens || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

function itemRow(item: RequestedItem): ScreenRow {
  return {
    id: `item:${item.id}`,
    text: `${clean(item.name)} [${clean(item.id)}]`,
    detail: `${item.kind} | ${item.tokens.toLocaleString("en-US")} tokens`,
    selected: false,
  };
}

function makeActions(page: ReviewPage): ScreenAction[] {
  return [
    {
      id: SHOW_FULL_REQUEST_ACTION,
      label: "Show full request",
      enabled: page !== "full",
      confirm: false,
    },
    {
      id: SHOW_SMALLER_LOAD_ACTION,
      label: "Show smaller load",
      enabled: page !== "smaller",
      confirm: false,
    },
    {
      id: RETURN_TO_PENDING_REQUEST_ACTION,
      label: "Return to pending request",
      enabled: true,
      confirm: false,
    },
  ];
}

function makeView(
  page: ReviewPage,
  full: Extract<
    ReturnType<typeof planWaitingLoadRetry>["plan"],
    { status: "waiting" }
  >,
  requestId: string,
  smaller: Exclude<
    ReturnType<typeof planWaitingLoadRetry>["plan"],
    { status: "refused" }
  >,
  requested: readonly RequestedItem[],
  chosenIds: readonly string[],
): ScreenView {
  const rows: ScreenRow[] = [];
  const notices = [
    `Original full request score: ${full.score.display} (limit ${full.limit}).`,
    `Pending request: ${clean(requestId)}. It remains unanswered.`,
  ];

  if (page === "full") {
    rows.push(...full.bySize.map(itemRow));
    return {
      title: "Full request",
      query: "",
      notices: [
        ...notices,
        "Requested items ordered by size, largest first.",
        "This request is still waiting for your answer.",
      ],
      rows,
      actions: makeActions(page),
    };
  }

  if (smaller.status === "waiting") {
    rows.push(...ordered(smaller.bySize).map(itemRow));
    notices.push(
      `Smaller selection score: ${smaller.score.display} (limit ${smaller.limit}); still waiting.`,
    );
  } else {
    rows.push(...ordered(smaller.items).map(itemRow));
    notices.push(
      `Smaller selection score: ${smaller.score.display} (limit 75); ready to proceed under the existing policy.`,
    );
  }

  const leftOut =
    smaller.status === "go-ahead"
      ? smaller.leftOut
      : ordered(requested.filter((item) => !chosenIds.includes(item.id))).map(
          (item) => ({
            id: item.id,
            name: item.name,
            tokens: item.tokens,
            reason: `Left out; the smaller selection still scores ${smaller.score.display} (limit ${smaller.limit}).`,
          }),
        );
  if (leftOut.length > 0) {
    notices.push("Left out from this selection:");
    for (const item of leftOut) {
      rows.push({
        id: `omitted:${item.id}`,
        text: `Left out: ${clean(item.name)} [${clean(item.id)}]`,
        detail: `${item.tokens.toLocaleString("en-US")} tokens | ${clean(item.reason)}`,
        selected: false,
      });
    }
  }
  return {
    title: "Smaller load",
    query: "",
    notices,
    rows,
    actions: makeActions(page),
  };
}

function resolveEvent(
  event: ScreenEvent,
  page: ReviewPage,
  requestId: string,
): ReviewPage | PiSmallerLoadReviewIntent | null {
  if (event.type === "close") return { type: "close" };
  if (event.type !== "action") return null;
  if (event.actionId === RETURN_TO_PENDING_REQUEST_ACTION) {
    return { type: "return-to-pending-request", requestId };
  }
  if (event.actionId === SHOW_FULL_REQUEST_ACTION && page !== "full") {
    return "full";
  }
  if (event.actionId === SHOW_SMALLER_LOAD_ACTION && page !== "smaller") {
    return "smaller";
  }
  return null;
}

export function createPiSmallerLoadReview(
  input: PiSmallerLoadReviewInput,
  emit: (intent: PiSmallerLoadReviewIntent) => void,
): PiSmallerLoadReview {
  const fullResult = planWaitingLoadRetry({
    requested: input.requested,
    context: input.context,
    belt: input.belt,
    waitingRequests: input.waitingRequests,
    pendingRequestId: input.pendingRequestId,
    chosenIds: input.requested.map((item) => item.id),
  });
  if (
    fullResult.plan.status !== "waiting" ||
    fullResult.waitingRequest === null
  ) {
    throw new Error(
      fullResult.plan.status === "refused"
        ? fullResult.plan.reason
        : "The pending full request is no longer waiting at the strong-warning limit.",
    );
  }
  const fullPlan = fullResult.plan;
  const requestId = fullResult.waitingRequest.id;

  const smallerResult = planWaitingLoadRetry({
    requested: input.requested,
    context: input.context,
    belt: input.belt,
    waitingRequests: input.waitingRequests,
    pendingRequestId: input.pendingRequestId,
    chosenIds: input.chosenIds,
  });
  if (smallerResult.plan.status === "refused") {
    throw new Error(smallerResult.plan.reason);
  }
  const smallerPlan = smallerResult.plan;

  let page: ReviewPage = "full";
  let currentView = makeView(
    page,
    fullPlan,
    requestId,
    smallerPlan,
    input.requested,
    input.chosenIds,
  );
  const screen = createScreen(currentView, (event) => {
    const result = resolveEvent(event, page, input.pendingRequestId);
    if (result === "full" || result === "smaller") {
      page = result;
      currentView = makeView(
        page,
        fullPlan,
        requestId,
        smallerPlan,
        input.requested,
        input.chosenIds,
      );
      screen.update(currentView);
    } else if (result !== null) {
      emit(result);
    }
  });

  return {
    render: (width) => screen.render(width),
    handleInput: (data) => screen.handleInput(data),
    view: () => ({
      ...currentView,
      notices: [...currentView.notices],
      rows: currentView.rows.map((row) => ({ ...row })),
      actions: currentView.actions.map((action) => ({ ...action })),
    }),
    actions: () => currentView.actions.map((action) => ({ ...action })),
  };
}
