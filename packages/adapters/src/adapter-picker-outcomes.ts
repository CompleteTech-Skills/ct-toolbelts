import type { AgentAdapter } from "./adapter-contract.ts";

export type PickerOpenResult = "opened" | "link-shown";

export type PickerOutcome =
  | { readonly status: "opened"; readonly url: string }
  | { readonly status: "link-shown"; readonly url: string }
  | { readonly status: "unsupported"; readonly reason: string };

export type PickerObservedOutcome = PickerOpenResult | "rejected" | "invalid";

export type PickerCallRecord = {
  readonly index: number;
  readonly url: string;
  readonly outcome: PickerObservedOutcome;
  readonly settledOrder: number;
  readonly error?: string;
};

export type PickerAttemptRecord =
  | {
      readonly index: number;
      readonly url: string;
      readonly outcome: PickerObservedOutcome;
      readonly error?: string;
    }
  | {
      readonly status: "unsupported";
      readonly reason: string;
    };

export type Deferred<T> = {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
};

export type FakePickerBehavior =
  | { readonly result: PickerOpenResult }
  | { readonly rejectWith: unknown }
  | { readonly promise: Promise<PickerOpenResult> };

export type FakePickerOpener = {
  open(url: string): Promise<PickerOpenResult>;
  readonly calls: readonly PickerCallRecord[];
};

export type CheckPickerOutcomesOptions = {
  readonly destinations?: readonly string[];
  readonly expected?: readonly PickerObservedOutcome[] | "unsupported";
  readonly concurrent?: boolean;
  readonly verifyReverseSettlement?: boolean;
  readonly inspectCalls?: () =>
    readonly PickerCallRecord[] | Promise<readonly PickerCallRecord[]>;
};

export type PickerOutcomeCheckReport = {
  readonly problems: readonly string[];
  readonly attempts: readonly PickerAttemptRecord[];
  readonly calls: readonly PickerCallRecord[];
};

export const DEFAULT_PICKER_DESTINATIONS: readonly string[] = Object.freeze([
  "http://127.0.0.1:1/picker-first",
  "http://127.0.0.1:2/picker-second",
]);

function isOpenPickerSupport(
  value: unknown,
): value is
  | { supported: true; use: (url: string) => Promise<PickerOpenResult> }
  | { supported: false; reason: string } {
  if (typeof value !== "object" || value === null || !("supported" in value)) {
    return false;
  }
  const support = value as {
    supported?: unknown;
    use?: unknown;
    reason?: unknown;
  };
  if (support.supported === true) {
    return typeof support.use === "function";
  }
  return support.supported === false && typeof support.reason === "string";
}

function isPickerOpenResult(value: unknown): value is PickerOpenResult {
  return value === "opened" || value === "link-shown";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function createFakePickerOpener(
  script:
    | readonly FakePickerBehavior[]
    | ((url: string, index: number) => Promise<PickerOpenResult>) = [],
): FakePickerOpener {
  const calls: PickerCallRecord[] = [];
  let nextIndex = 0;
  let settledCount = 0;

  async function open(url: string): Promise<PickerOpenResult> {
    const index = nextIndex++;
    try {
      let result: unknown;
      if (typeof script === "function") {
        result = await script(url, index);
      } else {
        const step = script[index];
        if (!step) {
          throw new Error(`no fake picker step configured for call ${index}`);
        }
        if ("rejectWith" in step) {
          throw step.rejectWith;
        }
        result = "promise" in step ? await step.promise : step.result;
      }

      const settledOrder = ++settledCount;
      if (!isPickerOpenResult(result)) {
        calls.push({
          index,
          url,
          outcome: "invalid",
          settledOrder,
        });
        return result as PickerOpenResult;
      }
      calls.push({
        index,
        url,
        outcome: result,
        settledOrder,
      });
      return result;
    } catch (error) {
      calls.push({
        index,
        url,
        outcome: "rejected",
        settledOrder: ++settledCount,
        error: errorMessage(error),
      });
      throw error;
    }
  }

  return {
    open,
    get calls(): readonly PickerCallRecord[] {
      return calls.map((entry) => ({ ...entry }));
    },
  };
}

export async function openPickerWithOutcome(
  adapter: AgentAdapter,
  url: string,
): Promise<PickerOutcome> {
  if (!adapter || typeof adapter !== "object") {
    throw new TypeError("adapter is missing");
  }
  const support: unknown = adapter.openPicker;
  if (!isOpenPickerSupport(support)) {
    throw new TypeError("openPicker is missing or malformed");
  }
  if (!support.supported) {
    if (support.reason.trim().length === 0) {
      throw new TypeError("openPicker has an empty unsupported reason");
    }
    return { status: "unsupported", reason: support.reason };
  }
  const result: unknown = await support.use(url);
  if (!isPickerOpenResult(result)) {
    throw new TypeError("openPicker returned an invalid result");
  }
  return { status: result, url };
}

function detachCalls(
  rawCalls: readonly PickerCallRecord[],
): PickerCallRecord[] {
  return rawCalls.map((entry) =>
    entry && typeof entry === "object" ? { ...entry } : entry,
  );
}

function isValidOneBasedPosition(
  value: unknown,
  count: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= count
  );
}

export async function checkPickerOutcomes(
  adapter: AgentAdapter,
  options: CheckPickerOutcomesOptions = {},
): Promise<PickerOutcomeCheckReport> {
  const problems: string[] = [];
  const attempts: PickerAttemptRecord[] = [];
  let calls: readonly PickerCallRecord[] = [];

  if (!adapter || typeof adapter !== "object") {
    problems.push("adapter is missing");
    return { problems, attempts, calls };
  }

  const support: unknown = adapter.openPicker;
  if (!isOpenPickerSupport(support)) {
    problems.push("openPicker is missing or malformed");
    return { problems, attempts, calls };
  }

  const inspectCalls = options.inspectCalls;
  const concurrent = options.concurrent === true;
  const verifyReverseSettlement = options.verifyReverseSettlement === true;
  const expected = Array.isArray(options.expected)
    ? [...options.expected]
    : options.expected;

  if (!support.supported) {
    if (support.reason.trim().length === 0) {
      problems.push("openPicker has an empty unsupported reason");
    }
    attempts.push({ status: "unsupported", reason: support.reason });
    if (expected !== undefined && expected !== "unsupported") {
      problems.push("openPicker was unexpectedly unsupported");
    }
    if (inspectCalls) {
      const inspected = await inspectCalls();
      if (!Array.isArray(inspected)) {
        problems.push("openPicker call log must be an array");
      } else {
        calls = detachCalls(inspected);
        if (calls.length !== 0) {
          problems.push(
            `unsupported openPicker recorded ${calls.length} unexpected call(s)`,
          );
        }
      }
    }
    return { problems, attempts, calls };
  }

  const destinations = [
    ...(options.destinations ?? DEFAULT_PICKER_DESTINATIONS),
  ];
  if (destinations.length === 0) {
    problems.push("at least one picker destination is required");
    return { problems, attempts, calls };
  }

  const seenDestinations = new Set<string>();
  for (let i = 0; i < destinations.length; i++) {
    const destination = destinations[i];
    if (typeof destination !== "string" || destination.trim().length === 0) {
      problems.push(`picker destination ${i} is empty or invalid`);
    } else if (seenDestinations.has(destination)) {
      problems.push(
        `picker destination ${i} duplicates an earlier destination`,
      );
    } else {
      seenDestinations.add(destination);
    }
  }

  if (expected === "unsupported") {
    problems.push("openPicker was expected to be unsupported");
  } else if (
    expected !== undefined &&
    expected.length !== destinations.length
  ) {
    problems.push(
      "expected outcomes length does not match destinations length",
    );
  }

  const runOne = async (
    url: string,
    index: number,
  ): Promise<PickerAttemptRecord> => {
    try {
      const result: unknown = await support.use(url);
      if (!isPickerOpenResult(result)) {
        return { index, url, outcome: "invalid" };
      }
      return { index, url, outcome: result };
    } catch (error) {
      return { index, url, outcome: "rejected", error: errorMessage(error) };
    }
  };

  let results: PickerAttemptRecord[];
  if (concurrent) {
    results = await Promise.all(
      destinations.map((url, index) => runOne(url, index)),
    );
  } else {
    results = [];
    for (let i = 0; i < destinations.length; i++) {
      results.push(await runOne(destinations[i], i));
    }
  }

  const expectedList = Array.isArray(expected) ? expected : undefined;

  for (let i = 0; i < results.length; i++) {
    const attempt = results[i];
    attempts.push(attempt);
    if (!("index" in attempt)) continue;
    const expectedOutcome = expectedList?.[i];

    if (expectedOutcome !== undefined) {
      if (attempt.outcome !== expectedOutcome) {
        problems.push(
          `picker call ${i} expected ${expectedOutcome} but got ${attempt.outcome}`,
        );
      }
    } else if (attempt.outcome === "invalid") {
      problems.push(`picker call ${i} returned an invalid result`);
    } else if (attempt.outcome === "rejected") {
      problems.push(`picker call ${i} threw an error`);
    }
  }

  const reversePrerequisiteMet = concurrent && destinations.length >= 2;
  if (verifyReverseSettlement && !reversePrerequisiteMet) {
    problems.push(
      "reverse settlement check requires concurrent mode and at least two destinations",
    );
  }

  if (!inspectCalls) {
    if (verifyReverseSettlement) {
      problems.push("reverse settlement check requires inspectCalls");
    }
    return { problems, attempts, calls };
  }

  const inspected = await inspectCalls();
  if (!Array.isArray(inspected)) {
    problems.push("openPicker call log must be an array");
    if (verifyReverseSettlement && reversePrerequisiteMet) {
      problems.push(
        "reverse settlement check cannot verify missing or invalid call log",
      );
    }
    return { problems, attempts, calls };
  }

  calls = detachCalls(inspected);
  if (calls.length !== destinations.length) {
    problems.push(
      `openPicker recorded ${calls.length} call(s), expected ${destinations.length}`,
    );
    if (verifyReverseSettlement && reversePrerequisiteMet) {
      problems.push(
        "reverse settlement check cannot verify incomplete call log",
      );
    }
    return { problems, attempts, calls };
  }

  const byIndexMap = new Map<number, PickerCallRecord>();
  let indexesValid = true;
  for (const call of calls) {
    if (
      !call ||
      typeof call !== "object" ||
      typeof call.index !== "number" ||
      !Number.isInteger(call.index) ||
      call.index < 0 ||
      call.index >= destinations.length
    ) {
      indexesValid = false;
      problems.push(
        `openPicker call log has invalid call index (${String(call?.index)})`,
      );
      continue;
    }
    if (byIndexMap.has(call.index)) {
      indexesValid = false;
      problems.push(`openPicker call log has duplicate index ${call.index}`);
      continue;
    }
    byIndexMap.set(call.index, call);
  }

  for (let i = 0; i < destinations.length; i++) {
    const call = byIndexMap.get(i);
    if (!call) {
      indexesValid = false;
      problems.push(`openPicker call log is missing index ${i}`);
      continue;
    }
    if (call.url !== destinations[i]) {
      problems.push(
        `openPicker call ${i} used wrong destination (${call.url})`,
      );
    }
    const attempt = results[i];
    if (attempt && "index" in attempt && call.outcome !== attempt.outcome) {
      problems.push(
        `openPicker call ${i} outcome (${attempt.outcome}) did not match log (${call.outcome})`,
      );
    }
  }

  if (verifyReverseSettlement && reversePrerequisiteMet) {
    if (!indexesValid) {
      problems.push(
        "reverse settlement check requires valid unique call indexes",
      );
    } else {
      const seenSettledOrders = new Set<number>();
      const settledOrders: number[] = [];
      let settlementPositionsValid = true;
      for (let i = 0; i < destinations.length; i++) {
        const call = byIndexMap.get(i)!;
        const order = call.settledOrder;
        if (!isValidOneBasedPosition(order, destinations.length)) {
          settlementPositionsValid = false;
          problems.push(
            `openPicker call ${i} has invalid settlement position (${String(order)})`,
          );
          continue;
        }
        if (seenSettledOrders.has(order)) {
          settlementPositionsValid = false;
          problems.push(
            `openPicker call log has duplicate settlement position ${order}`,
          );
          continue;
        }
        seenSettledOrders.add(order);
        settledOrders.push(order);
      }

      if (!settlementPositionsValid) {
        problems.push(
          "reverse settlement check requires valid unique one-based settlement positions",
        );
      } else {
        for (let i = 1; i < settledOrders.length; i++) {
          if (settledOrders[i] >= settledOrders[i - 1]) {
            problems.push("picker callbacks did not settle in reverse order");
            break;
          }
        }
      }
    }
  }

  return { problems, attempts, calls };
}
