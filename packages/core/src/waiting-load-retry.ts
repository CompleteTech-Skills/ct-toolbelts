import {
  planUnattendedLoad,
  whatWasLeftOut,
  type LoadContext,
  type LoadPlan,
  type RequestedItem,
} from "./smaller-load.ts";
import {
  createWaitingRequests,
  type WaitingRequest,
} from "./waiting-requests.ts";

type WaitingRequests = ReturnType<typeof createWaitingRequests>;

export type WaitingLoadRetryInput = {
  requested: readonly RequestedItem[];
  context: LoadContext;
  belt: { id: string; name: string; version: string };
  waitingRequests: WaitingRequests;
  pendingRequestId?: string;
  chosenIds?: readonly string[];
};

export type WaitingLoadRetryResult = {
  plan: LoadPlan;
  waitingRequest: WaitingRequest | null;
  whatWasLeftOut: string;
};

function refused(reason: string): WaitingLoadRetryResult {
  return {
    plan: { status: "refused", reason },
    waitingRequest: null,
    whatWasLeftOut: "",
  };
}

/** Plan an unattended load and keep a strong-warning request available to its user. */
export function planWaitingLoadRetry(
  input: WaitingLoadRetryInput,
): WaitingLoadRetryResult {
  const { requested, context, belt, waitingRequests, pendingRequestId } = input;

  if (input.chosenIds !== undefined) {
    if (typeof pendingRequestId !== "string" || pendingRequestId.length === 0) {
      return refused(
        "A pending score request is required to retry a smaller load.",
      );
    }
    const pending = waitingRequests
      .list()
      .find((request) => request.id === pendingRequestId);
    if (
      pending === undefined ||
      pending.status !== "waiting" ||
      pending.kind !== "score" ||
      pending.itemId !== belt.id ||
      pending.version !== belt.version ||
      pending.operation !== "load"
    ) {
      return refused(
        "The pending score request does not match this belt version.",
      );
    }

    const plan = planUnattendedLoad(requested, context, input.chosenIds);
    return {
      plan,
      waitingRequest: pending,
      whatWasLeftOut:
        plan.status === "go-ahead"
          ? whatWasLeftOut(
              plan.score,
              plan.leftOut,
              context.settings?.strongWarning,
            )
          : "",
    };
  }

  const plan = planUnattendedLoad(requested, context);
  if (plan.status !== "waiting") {
    return { plan, waitingRequest: null, whatWasLeftOut: "" };
  }

  const waitingRequest = waitingRequests.add({
    kind: "score",
    itemId: belt.id,
    itemName: belt.name,
    version: belt.version,
    operation: "load",
    reason: plan.agentMessage,
  });
  return { plan, waitingRequest, whatWasLeftOut: "" };
}
