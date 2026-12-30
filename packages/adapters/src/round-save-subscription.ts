import {
  createRoundSaveCoordinator,
  type RoundSaveCoordinator,
  type RoundSaveCoordinatorOptions,
} from "../../core/src/round-save-coordinator.ts";
import type { AgentAdapter } from "./adapter-contract.ts";
import {
  subscribeRoundEvents,
  type RoundEventSubscription,
} from "./round-event-subscription.ts";

export type RoundSaveSubscriptionOptions = RoundSaveCoordinatorOptions & {
  adapter: Pick<AgentAdapter, "rounds">;
  sessionId: string;
  onError?: (error: unknown) => void;
};

export type RoundSaveSubscription = RoundEventSubscription & {
  coordinator: RoundSaveCoordinator;
};

/**
 * Wire an adapter's round-end hook to a per-session round save coordinator,
 * using the coordinator as the round event sink so command events and
 * completed rounds are recorded on the same event store.
 */
export function subscribeRoundSave(
  options: RoundSaveSubscriptionOptions,
): RoundSaveSubscription {
  const {
    adapter,
    sessionId,
    onError,
    project,
    events,
    memory,
    beltItems,
    candidates,
    takenNames,
    job,
    afterRounds,
    present,
    onAnswer,
  } = options;

  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems,
    candidates,
    ...(takenNames !== undefined ? { takenNames } : {}),
    ...(job !== undefined ? { job } : {}),
    ...(afterRounds !== undefined ? { afterRounds } : {}),
    present,
    ...(onAnswer !== undefined ? { onAnswer } : {}),
  });

  const subscription = subscribeRoundEvents({
    adapter,
    sessionId,
    events: coordinator,
    ...(onError !== undefined ? { onError } : {}),
  });

  return {
    ...subscription,
    coordinator,
  };
}
