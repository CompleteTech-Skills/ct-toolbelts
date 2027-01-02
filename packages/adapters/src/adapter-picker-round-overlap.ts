import type { AgentAdapter, RoundEnd } from "./adapter-contract.ts";

export type PickerResult = "opened" | "link-shown";

export type PickerRoundOverlapHooks = {
  openPicker: () => Promise<PickerResult>;
};

export type PickerRoundOverlapAdapter = Pick<
  AgentAdapter,
  "openPicker" | "rounds"
>;

export type PickerRoundOverlapScenario = {
  createAdapter: (hooks: PickerRoundOverlapHooks) => {
    adapter: PickerRoundOverlapAdapter;
    emitRound: (event: RoundEnd) => void;
  };
  startPickerRequest: (
    openPicker: () => Promise<PickerResult>,
  ) => Promise<PickerResult>;
  completePickerRequest: (
    complete: (result: PickerResult | { reject: unknown }) => void,
    result: PickerResult | { reject: unknown },
  ) => void;
  emitRound: (sessionId: string) => void;
};

export type PickerRoundOverlapReport = {
  problems: string[];
  unsupported?: { capability: "openPicker" | "rounds"; reason: string };
};

export async function checkPickerRoundOverlap(
  scenario: PickerRoundOverlapScenario,
): Promise<PickerRoundOverlapReport> {
  const problems: string[] = [];
  let resolvePicker: ((result: PickerResult) => void) | undefined;
  let rejectPicker: ((error: unknown) => void) | undefined;
  const openPicker = (): Promise<PickerResult> =>
    new Promise((resolve, reject) => {
      resolvePicker = resolve;
      rejectPicker = reject;
    });
  const completePicker = (result: PickerResult | { reject: unknown }): void => {
    if (typeof result === "object" && result !== null && "reject" in result)
      rejectPicker?.(result.reject);
    else resolvePicker?.(result);
    resolvePicker = undefined;
    rejectPicker = undefined;
  };
  const created = scenario.createAdapter({
    openPicker,
  });
  const { adapter, emitRound } = created;

  if (!adapter || typeof adapter !== "object") {
    return { problems: ["adapter factory returned no adapter"] };
  }
  for (const [capability, support] of [
    ["openPicker", adapter.openPicker],
    ["rounds", adapter.rounds],
  ] as const) {
    if (
      !support ||
      typeof support !== "object" ||
      typeof support.supported !== "boolean"
    ) {
      problems.push(`${capability} is missing or malformed`);
    } else if (!support.supported) {
      if (support.reason.trim().length === 0) {
        problems.push(`${capability} has an empty unsupported reason`);
      }
      return problems.length
        ? { problems }
        : { problems, unsupported: { capability, reason: support.reason } };
    } else if (typeof support.use !== "function") {
      problems.push(`${capability} is missing or malformed`);
    }
  }
  if (problems.length > 0) return { problems };
  if (!adapter.openPicker.supported) {
    return {
      problems,
      unsupported: {
        capability: "openPicker",
        reason: adapter.openPicker.reason,
      },
    };
  }
  if (!adapter.rounds.supported) {
    return {
      problems,
      unsupported: { capability: "rounds", reason: adapter.rounds.reason },
    };
  }
  const openPickerUse = adapter.openPicker.use;
  const subscribeRounds = adapter.rounds.use;

  let unsubscribe: (() => void) | undefined;
  const observed: string[] = [];
  try {
    unsubscribe = subscribeRounds((event) => {
      if (event?.sessionId === "picker-overlap-session")
        observed.push(event.sessionId);
    });
    if (typeof unsubscribe !== "function") {
      return { problems: ["rounds did not return an unsubscribe function"] };
    }

    const firstRequest = scenario.startPickerRequest(() =>
      openPickerUse("synthetic://picker"),
    );
    scenario.emitRound("picker-overlap-session");
    scenario.completePickerRequest(completePicker, "link-shown");
    const firstResult = await firstRequest;
    if (firstResult !== "link-shown")
      problems.push("picker link fallback did not resolve as link-shown");
    scenario.emitRound("picker-overlap-session");

    const secondRequest = scenario.startPickerRequest(() =>
      openPickerUse("synthetic://picker"),
    );
    scenario.emitRound("picker-overlap-session");
    scenario.completePickerRequest(completePicker, {
      reject: new Error("synthetic picker rejection"),
    });
    try {
      await secondRequest;
      problems.push("picker rejection unexpectedly resolved");
    } catch {
      // Rejection is the recovery path under contract.
    }
    scenario.emitRound("picker-overlap-session");

    if (observed.length !== 4) {
      problems.push(
        `active round subscriber lost or duplicated events across picker overlap (expected 4, got ${observed.length})`,
      );
    }

    let disposedCalls = 0;
    const disposeDuringWait = subscribeRounds(() => disposedCalls++);
    if (typeof disposeDuringWait !== "function") {
      problems.push(
        "rounds did not return an unsubscribe function for disposal check",
      );
    } else {
      const thirdRequest = scenario.startPickerRequest(() =>
        openPickerUse("synthetic://picker"),
      );
      disposeDuringWait();
      scenario.emitRound("picker-overlap-session");
      scenario.completePickerRequest(completePicker, "opened");
      await thirdRequest;
      if (disposedCalls !== 0)
        problems.push(
          "disposed round subscriber received an event while picker was pending",
        );
    }

    let recoveredCalls = 0;
    const unsubscribeRecovered = subscribeRounds(() => recoveredCalls++);
    scenario.emitRound("picker-overlap-session");
    unsubscribeRecovered();
    if (recoveredCalls !== 1) {
      problems.push(
        `new round subscriber did not recover after picker completion (expected 1, got ${recoveredCalls})`,
      );
    }
  } catch (error) {
    problems.push(
      `picker-round overlap check could not complete: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    unsubscribe?.();
  }
  return { problems };
}
