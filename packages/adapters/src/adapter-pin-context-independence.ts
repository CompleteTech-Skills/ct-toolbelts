import {
  pinBelt,
  readContext,
  type AgentAdapter,
  type ContextReport,
  type Pin,
  type Support,
} from "./adapter-contract.ts";

export type PinContextOrder = "pin-first" | "context-first";

export type PinContextFixture = {
  readonly label: string;
  readonly project: string | null;
  readonly expectedContext: ContextReport;
  readonly adapter: Pick<AgentAdapter, "agent" | "pinning" | "contextSize">;
  /** Resolves when this fixture's selector is pending, for a real overlap. */
  readonly waitForPinPending?: () => Promise<(() => void) | void>;
  /** Optional hook returning pins delivered to this fixture's isolated store. */
  readonly inspectDeliveredPins?: () =>
    readonly Pin[] | Promise<readonly Pin[]>;
};

export type PinContextCheckOptions = {
  readonly belt?: string;
  readonly orders?: readonly PinContextOrder[];
  readonly expectContextRejectionOn?: "left" | "right";
};

export type PinContextCheckResult = {
  readonly problems: string[];
  readonly unsupported: string[];
  readonly checkedOrders: readonly PinContextOrder[];
};

const NOT_CHECKED_REASON = "not checked by pin-context independence kit";
const DEFAULT_BELT = "adapter-pin-context-check";
const DEFAULT_ORDERS: readonly PinContextOrder[] = [
  "pin-first",
  "context-first",
];

type Deferred<T> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T | PromiseLike<T>) => void;
  readonly reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sameContext(actual: unknown, expected: ContextReport): boolean {
  if (actual === null || typeof actual !== "object") return false;
  const report = actual as Partial<ContextReport>;
  return (
    report.totalWindow === expected.totalWindow &&
    report.freeSpace === expected.freeSpace
  );
}

function formatContext(report: unknown): string {
  if (report === null || typeof report !== "object") return String(report);
  const value = report as Partial<ContextReport>;
  return `{totalWindow:${String(value.totalWindow)},freeSpace:${String(value.freeSpace)}}`;
}

function unsupportedReason<T>(capability: Support<T>): string | null {
  if (typeof capability !== "object" || capability === null) return null;
  if (!("supported" in capability) || capability.supported !== false) {
    return null;
  }
  return typeof capability.reason === "string" && capability.reason.trim()
    ? capability.reason
    : "reason missing";
}

function isSupported<T>(
  capability: Support<T>,
): capability is { supported: true; use: T } {
  return (
    typeof capability === "object" &&
    capability !== null &&
    "supported" in capability &&
    capability.supported === true
  );
}

function toFullAdapter(
  partial: Pick<AgentAdapter, "agent" | "pinning" | "contextSize">,
): AgentAdapter {
  const unused = { supported: false, reason: NOT_CHECKED_REASON } as const;
  return {
    agent: partial.agent,
    openPicker: unused,
    contextSize: partial.contextSize,
    rounds: unused,
    pinning: partial.pinning,
    reload: unused,
    presence: unused,
  };
}

function validateFixtureCapabilities(
  fixture: PinContextFixture,
  problems: string[],
  unsupported: string[],
): void {
  const pinReason = unsupportedReason(fixture.adapter.pinning);
  if (pinReason !== null) {
    unsupported.push(`${fixture.label}: pinning unsupported (${pinReason})`);
  } else if (!isSupported(fixture.adapter.pinning)) {
    problems.push(`${fixture.label}: pinning missing or malformed`);
  } else if (typeof fixture.waitForPinPending !== "function") {
    problems.push(
      `${fixture.label}: waitForPinPending is required for supported pinning`,
    );
  }

  const contextReason = unsupportedReason(fixture.adapter.contextSize);
  if (contextReason !== null) {
    unsupported.push(
      `${fixture.label}: contextSize unsupported (${contextReason})`,
    );
  } else if (!isSupported(fixture.adapter.contextSize)) {
    problems.push(`${fixture.label}: contextSize missing or malformed`);
  }
}

async function settleSafely<T>(
  promise: Promise<T>,
): Promise<PromiseSettledResult<T>> {
  try {
    return { status: "fulfilled", value: await promise };
  } catch (reason) {
    return { status: "rejected", reason };
  }
}

async function runInterleavedRound(params: {
  readonly order: PinContextOrder;
  readonly belt: string;
  readonly pinFixture: PinContextFixture;
  readonly contextFixture: PinContextFixture;
  readonly expectContextRejection: boolean;
  readonly problems: string[];
}): Promise<void> {
  const {
    order,
    belt,
    pinFixture,
    contextFixture,
    expectContextRejection,
    problems,
  } = params;
  const tag = `${pinFixture.label}->${contextFixture.label} (${order})`;

  const pinRelease = createDeferred<void>();
  const contextRelease = createDeferred<void>();
  let rawPinSettled = true;
  let contextStartedDuringPendingPin = false;

  const pinAdapter = toFullAdapter(pinFixture.adapter);
  const gatedPinAdapter: AgentAdapter = isSupported(pinAdapter.pinning)
    ? {
        ...pinAdapter,
        pinning: {
          supported: true,
          use: {
            select: async (pin) => {
              const owner = (
                pinAdapter.pinning as Extract<
                  typeof pinAdapter.pinning,
                  { supported: true }
                >
              ).use;
              rawPinSettled = false;
              let inner: ReturnType<typeof owner.select>;
              try {
                inner = owner.select.call(owner, pin);
              } catch (error) {
                rawPinSettled = true;
                throw error;
              }
              void Promise.resolve(inner).then(
                () => {
                  rawPinSettled = true;
                },
                () => {
                  rawPinSettled = true;
                },
              );
              inner.catch(() => {});
              await pinRelease.promise;
              return inner;
            },
            deliver: async (pin, destination) => {
              const owner = (
                pinAdapter.pinning as Extract<
                  typeof pinAdapter.pinning,
                  { supported: true }
                >
              ).use;
              return owner.deliver.call(owner, pin, destination);
            },
          },
        },
      }
    : pinAdapter;

  const contextAdapter = toFullAdapter(contextFixture.adapter);
  const gatedContextAdapter: AgentAdapter = isSupported(
    contextAdapter.contextSize,
  )
    ? {
        ...contextAdapter,
        contextSize: {
          supported: true,
          use: async () => {
            await contextRelease.promise;
            const owner = contextAdapter.contextSize as Extract<
              typeof contextAdapter.contextSize,
              { supported: true }
            >;
            contextStartedDuringPendingPin ||= !rawPinSettled;
            const inner = owner.use.call(owner);
            inner.catch(() => {});
            return inner;
          },
        },
      }
    : contextAdapter;

  const requestedPin: Pin = {
    belt,
    agent: pinFixture.adapter.agent,
    project: pinFixture.project,
  };

  const pinPromise = pinBelt(gatedPinAdapter, requestedPin);
  pinPromise.catch(() => {});
  const releasePin = isSupported(pinAdapter.pinning)
    ? await pinFixture.waitForPinPending!()
    : undefined;
  const contextPromise = readContext(gatedContextAdapter);
  contextPromise.catch(() => {});

  let pinSettled: PromiseSettledResult<Awaited<ReturnType<typeof pinBelt>>>;
  let contextSettled: PromiseSettledResult<
    Awaited<ReturnType<typeof readContext>>
  >;

  if (order === "pin-first") {
    releasePin?.();
    pinRelease.resolve();
    pinSettled = await settleSafely(pinPromise);
    contextRelease.resolve();
    contextSettled = await settleSafely(contextPromise);
  } else {
    contextRelease.resolve();
    contextSettled = await settleSafely(contextPromise);
    releasePin?.();
    pinRelease.resolve();
    pinSettled = await settleSafely(pinPromise);
  }

  if (
    order === "context-first" &&
    isSupported(pinAdapter.pinning) &&
    isSupported(contextAdapter.contextSize) &&
    !contextStartedDuringPendingPin
  ) {
    problems.push(
      `${tag}: contextSize did not start during pending pin lookup`,
    );
  }

  if (isSupported(pinAdapter.pinning)) {
    if (pinSettled.status !== "fulfilled") {
      problems.push(`${tag}: pinBelt rejected unexpectedly`);
    } else if (pinSettled.value.by !== "server") {
      problems.push(
        `${tag}: pinBelt did not complete via server (${pinSettled.value.by})`,
      );
    }
  } else {
    const expectedReason = unsupportedReason(pinAdapter.pinning);
    if (pinSettled.status !== "fulfilled") {
      problems.push(`${tag}: unsupported pinBelt rejected unexpectedly`);
    } else if (
      pinSettled.value.by !== "unavailable" ||
      pinSettled.value.reason !== expectedReason
    ) {
      problems.push(
        `${tag}: unsupported pinBelt did not preserve its unavailable reason`,
      );
    }
  }

  if (isSupported(contextAdapter.contextSize)) {
    if (expectContextRejection) {
      if (contextSettled.status !== "rejected") {
        problems.push(
          `${tag}: expected contextSize observation on ${contextFixture.label} to reject`,
        );
      }
    } else if (contextSettled.status !== "fulfilled") {
      problems.push(`${tag}: contextSize rejected unexpectedly`);
    } else if (
      !sameContext(contextSettled.value, contextFixture.expectedContext)
    ) {
      problems.push(
        `${tag}: contextSize returned wrong session report (expected ${formatContext(contextFixture.expectedContext)}, got ${formatContext(contextSettled.value)})`,
      );
    }
  } else {
    const fallback: ContextReport = { totalWindow: null, freeSpace: null };
    if (contextSettled.status !== "fulfilled") {
      problems.push(`${tag}: unsupported contextSize rejected unexpectedly`);
    } else if (!sameContext(contextSettled.value, fallback)) {
      problems.push(
        `${tag}: unsupported contextSize did not return null fields`,
      );
    }
  }
}

async function verifyFollowUpContext(
  fixture: PinContextFixture,
  problems: string[],
): Promise<void> {
  const full = toFullAdapter(fixture.adapter);
  const settled = await settleSafely(readContext(full));
  if (isSupported(full.contextSize)) {
    if (settled.status !== "fulfilled") {
      problems.push(
        `${fixture.label}: follow-up contextSize rejected unexpectedly`,
      );
    } else if (!sameContext(settled.value, fixture.expectedContext)) {
      problems.push(
        `${fixture.label}: follow-up contextSize returned wrong session report (expected ${formatContext(fixture.expectedContext)}, got ${formatContext(settled.value)})`,
      );
    }
  } else {
    const fallback: ContextReport = { totalWindow: null, freeSpace: null };
    if (settled.status !== "fulfilled") {
      problems.push(
        `${fixture.label}: unsupported follow-up contextSize rejected unexpectedly`,
      );
    } else if (!sameContext(settled.value, fallback)) {
      problems.push(
        `${fixture.label}: unsupported follow-up contextSize did not return null fields`,
      );
    }
  }
}

async function verifyDeliveredPins(
  fixture: PinContextFixture,
  belt: string,
  problems: string[],
): Promise<void> {
  if (!fixture.inspectDeliveredPins) return;
  const delivered = await fixture.inspectDeliveredPins();
  for (const pin of delivered) {
    if (
      pin.agent !== fixture.adapter.agent ||
      pin.belt !== belt ||
      pin.project !== fixture.project
    ) {
      problems.push(
        `${fixture.label}: delivered pin did not match its own session (expected project ${String(fixture.project)}, got ${String(pin.project)})`,
      );
    }
  }
}

/**
 * Checks that a pending pin lookup does not change which session receives a
 * context measurement across paired sessions, resolution orders, unsupported
 * capabilities, rejected observations, and a later follow-up read.
 */
export async function checkPinContextIndependence(
  fixtures: readonly [PinContextFixture, PinContextFixture],
  options: PinContextCheckOptions = {},
): Promise<PinContextCheckResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const [left, right] = fixtures;
  const belt = options.belt ?? DEFAULT_BELT;
  const orders = options.orders ?? DEFAULT_ORDERS;

  if (left.label === right.label) {
    problems.push("instances need distinct labels");
  }
  if (left.adapter.agent !== right.adapter.agent) {
    problems.push("instances use different agents");
  }
  if (left.project === right.project) {
    problems.push("instances need distinct projects");
  }
  if (sameContext(left.expectedContext, right.expectedContext)) {
    problems.push("instances need distinct context capacities");
  }

  validateFixtureCapabilities(left, problems, unsupported);
  validateFixtureCapabilities(right, problems, unsupported);

  if (problems.length === 0 && orders.length === 0) {
    problems.push("at least one resolution order is required");
  }

  const canRun =
    left.label !== right.label &&
    left.adapter.agent === right.adapter.agent &&
    left.project !== right.project &&
    !sameContext(left.expectedContext, right.expectedContext) &&
    (!isSupported(left.adapter.pinning) ||
      typeof left.waitForPinPending === "function") &&
    (!isSupported(right.adapter.pinning) ||
      typeof right.waitForPinPending === "function") &&
    orders.length > 0;

  if (canRun) {
    for (const order of orders) {
      await runInterleavedRound({
        order,
        belt,
        pinFixture: left,
        contextFixture: right,
        expectContextRejection: options.expectContextRejectionOn === "right",
        problems,
      });
      await runInterleavedRound({
        order,
        belt,
        pinFixture: right,
        contextFixture: left,
        expectContextRejection: options.expectContextRejectionOn === "left",
        problems,
      });
    }

    await verifyFollowUpContext(left, problems);
    await verifyFollowUpContext(right, problems);
    await verifyDeliveredPins(left, belt, problems);
    await verifyDeliveredPins(right, belt, problems);
  }

  return {
    problems,
    unsupported,
    checkedOrders: canRun ? [...orders] : [],
  };
}
