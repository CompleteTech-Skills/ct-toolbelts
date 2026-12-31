import { personIsPresent, pinBelt } from "./adapter-contract.ts";
import type {
  AgentAdapter,
  Pin,
  PinDelivery,
  Support,
  UnavailablePin,
} from "./adapter-contract.ts";

export type PresenceState = "present" | "absent" | "unknown";

export type PinOutcome = "succeed" | "fail" | "pending";

export type PresenceDuringPinWrite =
  { by: "server" } | { by: "folder"; folder: string };

export type PresenceDuringPinAdapter = Pick<
  AgentAdapter,
  "agent" | "pinning" | "presence"
>;

export type SuspendedPinContext = {
  /** Queries presence through the shared personIsPresent helper. */
  readonly readPresence: () => Promise<boolean>;
  /** Reports whether the wrapped pin delivery promise has settled yet. */
  readonly isDeliverySettled: () => boolean;
};

export type PresenceDuringPinOptions = {
  readonly pin: Pin;
  readonly pinOutcome: PinOutcome;
  readonly inspectServerPins: () => readonly Pin[] | Promise<readonly Pin[]>;
  readonly inspectPinWrites: () =>
    | readonly PresenceDuringPinWrite[]
    | Promise<readonly PresenceDuringPinWrite[]>;
  readonly observeWhileSuspended: (
    context: SuspendedPinContext,
  ) => Promise<void>;
  /** Expected boolean results from each readPresence() call in order. */
  readonly expectedPresenceReads?: readonly boolean[];
  /** Settles the deferred pin delivery when pinOutcome is "succeed" or "fail". */
  readonly settlePin?: () => void | Promise<void>;
  /** Optional hook awaited before returning when pinOutcome is "pending". */
  readonly releasePendingPin?: () => void | Promise<void>;
};

export type PresenceDuringPinResult = {
  readonly problems: string[];
  readonly unsupported: string[];
  readonly pinOutcome: PinOutcome;
  readonly presenceReads: readonly boolean[];
  readonly pinResult: PinDelivery | UnavailablePin | "pending" | "rejected";
  readonly selectionWrites: number;
  readonly deliveries: number;
};

export type OverlappingPresenceDuringPinResult = {
  readonly problems: string[];
  readonly left: PresenceDuringPinResult;
  readonly right: PresenceDuringPinResult;
};

const NOT_CHECKED_REASON = "not checked by presence-during-pin kit";

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function isSupport<T>(value: unknown): value is Support<T> {
  if (typeof value !== "object" || value === null || !("supported" in value)) {
    return false;
  }
  const support = value as {
    supported?: unknown;
    use?: unknown;
    reason?: unknown;
  };
  return support.supported === true
    ? support.use !== undefined
    : support.supported === false && typeof support.reason === "string";
}

function samePin(actual: Pin | undefined, expected: Pin): boolean {
  return (
    actual !== undefined &&
    actual.belt === expected.belt &&
    actual.agent === expected.agent &&
    actual.project === expected.project
  );
}

function toFullAdapter(partial: PresenceDuringPinAdapter): AgentAdapter {
  const unused = { supported: false, reason: NOT_CHECKED_REASON } as const;
  return {
    agent: partial.agent,
    openPicker: unused,
    contextSize: unused,
    rounds: unused,
    pinning: partial.pinning,
    reload: unused,
    presence: partial.presence,
  };
}

/**
 * Checks presence reporting while pin delivery is suspended.
 * Uses the shared pinBelt and personIsPresent helpers with no timing sleeps.
 */
export async function checkPresenceDuringPin(
  adapter: PresenceDuringPinAdapter,
  options: PresenceDuringPinOptions,
): Promise<PresenceDuringPinResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const presenceReads: boolean[] = [];
  let selectionWrites = 0;
  let deliveries = 0;
  let pinResult: PinDelivery | UnavailablePin | "pending" | "rejected" =
    "pending";

  if (!adapter || typeof adapter !== "object") {
    return {
      problems: ["adapter is missing"],
      unsupported,
      pinOutcome: options.pinOutcome,
      presenceReads,
      pinResult,
      selectionWrites,
      deliveries,
    };
  }

  if (!["claude-code", "codex", "antigravity", "pi"].includes(adapter.agent)) {
    problems.push("agent is missing or invalid");
  }

  const presence = adapter.presence;
  if (!isSupport(presence)) {
    problems.push("presence is missing or malformed");
  } else if (!presence.supported) {
    if (!presence.reason.trim()) {
      problems.push("presence has an empty unsupported reason");
    } else {
      unsupported.push(`presence unsupported (${presence.reason})`);
    }
  } else if (typeof presence.use !== "function") {
    problems.push("presence is missing or malformed");
  }

  const pinning = adapter.pinning;
  if (!isSupport(pinning)) {
    problems.push("pinning is missing or malformed");
  } else if (!pinning.supported) {
    if (!pinning.reason.trim()) {
      problems.push("pinning has an empty unsupported reason");
    } else {
      unsupported.push(`pinning unsupported (${pinning.reason})`);
    }
  } else if (
    typeof pinning.use !== "object" ||
    pinning.use === null ||
    typeof pinning.use.select !== "function" ||
    typeof pinning.use.deliver !== "function"
  ) {
    problems.push("pinning is missing or malformed");
  }

  const expectedPin: Pin = {
    belt: options.pin.belt,
    agent: options.pin.agent,
    project: options.pin.project,
  };

  let deliverySettled = false;
  const deliveryEntered = createDeferred<void>();
  const pinFinished = createDeferred<void>();

  const pinningUsable =
    isSupport(pinning) &&
    pinning.supported &&
    typeof pinning.use === "object" &&
    pinning.use !== null &&
    typeof pinning.use.select === "function" &&
    typeof pinning.use.deliver === "function";

  if (pinningUsable) {
    const initialPins = await options.inspectServerPins();
    if (initialPins.length !== 0) {
      problems.push("pinning test server is not empty");
    }
    const initialWrites = await options.inspectPinWrites();
    if (initialWrites.length !== 0) {
      problems.push("pinning test write log is not empty");
    }
  }

  const wrappedAdapter = toFullAdapter({
    agent: adapter.agent,
    presence: adapter.presence,
    pinning: pinningUsable
      ? {
          supported: true,
          use: {
            select: async (received) => {
              if (!samePin(received, expectedPin)) {
                problems.push("pinning selection received an invalid pin");
              }
              try {
                return await pinning.use.select(received);
              } finally {
                const writesAfterSelect = await options.inspectPinWrites();
                selectionWrites = writesAfterSelect.length;
                if (writesAfterSelect.length !== 0) {
                  problems.push("pinning selection wrote to the environment");
                }
                if (!samePin(received, expectedPin)) {
                  problems.push("pinning selection changed the pin");
                }
              }
            },
            deliver: async (received, destination) => {
              deliveries += 1;
              if (
                !samePin(received, expectedPin) ||
                destination.by !== "server"
              ) {
                problems.push("pinning delivery received invalid arguments");
              }
              deliveryEntered.resolve();
              try {
                await pinning.use.deliver(received, destination);
              } finally {
                deliverySettled = true;
              }
            },
          },
        }
      : adapter.pinning,
  });

  const readPresence = async (): Promise<boolean> => {
    const value = await personIsPresent(wrappedAdapter);
    presenceReads.push(value);
    return value;
  };

  let pinPromise: Promise<PinDelivery | UnavailablePin> | undefined;
  let pinError: unknown;
  let pinRejected = false;
  let pinValue: PinDelivery | UnavailablePin | undefined;

  if (isSupport(pinning)) {
    pinPromise = pinBelt(wrappedAdapter, expectedPin).then(
      (result) => {
        pinValue = result;
        pinFinished.resolve();
        return result;
      },
      (error: unknown) => {
        pinError = error;
        pinRejected = true;
        pinFinished.resolve();
        throw error;
      },
    );
    // Prevent unhandled rejection when pinOutcome is "fail" or "pending".
    pinPromise.catch(() => {});

    if (pinningUsable) {
      await Promise.race([deliveryEntered.promise, pinFinished.promise]);
    } else {
      await pinFinished.promise;
    }
  }

  const context: SuspendedPinContext = {
    readPresence,
    isDeliverySettled: () => deliverySettled,
  };

  try {
    await options.observeWhileSuspended(context);
  } catch {
    problems.push("observeWhileSuspended threw an error");
  }

  if (options.expectedPresenceReads !== undefined) {
    if (presenceReads.length !== options.expectedPresenceReads.length) {
      problems.push(
        `expected ${options.expectedPresenceReads.length} presence reads, got ${presenceReads.length}`,
      );
    } else {
      for (let i = 0; i < options.expectedPresenceReads.length; i += 1) {
        if (presenceReads[i] !== options.expectedPresenceReads[i]) {
          problems.push(
            `presence read ${i} returned ${String(presenceReads[i])}, expected ${String(options.expectedPresenceReads[i])}`,
          );
        }
      }
    }
  }

  if (pinPromise !== undefined && pinningUsable) {
    if (options.pinOutcome === "pending") {
      if (deliverySettled || pinValue !== undefined || pinRejected) {
        problems.push("pin settled before pending observation completed");
      }
      pinResult = "pending";
      if (options.releasePendingPin) {
        await options.releasePendingPin();
        await pinFinished.promise;
      }
    } else {
      if (options.settlePin) {
        await options.settlePin();
      }
      await pinFinished.promise;
      if (pinRejected) {
        pinResult = "rejected";
        if (options.pinOutcome === "succeed") {
          problems.push(
            `expected pin to succeed, but it rejected: ${String(pinError)}`,
          );
        }
      } else if (pinValue !== undefined) {
        pinResult = pinValue;
        if (options.pinOutcome === "fail") {
          problems.push("expected pin to fail, but it resolved");
        }
      }
    }

    const writes = await options.inspectPinWrites();
    if (writes.some((write) => write.by !== "server")) {
      problems.push("pinning wrote to an unintended folder");
    }

    if (options.pinOutcome === "succeed" && pinResult !== "pending") {
      if (
        typeof pinResult !== "object" ||
        pinResult === null ||
        pinResult.by !== "server"
      ) {
        problems.push("successful pin did not return a server delivery");
      }
      if (deliveries !== 1) {
        problems.push(
          `successful pin did not deliver exactly once (got ${deliveries})`,
        );
      }
      const stored = await options.inspectServerPins();
      if (stored.length !== 1 || !samePin(stored[0], expectedPin)) {
        problems.push("successful pin was not stored exactly once");
      }
      if (writes.filter((write) => write.by === "server").length !== 1) {
        problems.push("successful pin did not record exactly one server write");
      }
    } else if (options.pinOutcome === "fail") {
      const stored = await options.inspectServerPins();
      if (stored.length !== 0) {
        problems.push("failed pin unexpectedly stored a pin on the server");
      }
    }
  } else if (pinPromise !== undefined && isSupport(pinning)) {
    // Unsupported pinning path: verify unavailable result and zero writes.
    if (pinValue === undefined || pinValue.by !== "unavailable") {
      problems.push("unsupported pinning did not return unavailable");
    } else if (!pinning.supported && pinValue.reason !== pinning.reason) {
      problems.push("unsupported pinning returned an unexpected reason");
    } else {
      pinResult = pinValue;
    }
    if (deliveries !== 0) {
      problems.push("unsupported pinning unexpectedly started delivery");
    }
    const writes = await options.inspectPinWrites();
    if (writes.length !== 0) {
      problems.push(
        "unsupported pinning unexpectedly wrote to the environment",
      );
    }
  }

  return {
    problems,
    unsupported,
    pinOutcome: options.pinOutcome,
    presenceReads,
    pinResult,
    selectionWrites,
    deliveries,
  };
}

/**
 * Runs two presence-during-pin checks concurrently against separate adapters.
 */
export async function checkOverlappingPresenceDuringPin(
  left: {
    readonly label: string;
    readonly adapter: PresenceDuringPinAdapter;
    readonly options: PresenceDuringPinOptions;
  },
  right: {
    readonly label: string;
    readonly adapter: PresenceDuringPinAdapter;
    readonly options: PresenceDuringPinOptions;
  },
): Promise<OverlappingPresenceDuringPinResult> {
  const [leftResult, rightResult] = await Promise.all([
    checkPresenceDuringPin(left.adapter, left.options),
    checkPresenceDuringPin(right.adapter, right.options),
  ]);
  const problems = [
    ...leftResult.problems.map((problem) => `${left.label}: ${problem}`),
    ...rightResult.problems.map((problem) => `${right.label}: ${problem}`),
  ];
  return { problems, left: leftResult, right: rightResult };
}
