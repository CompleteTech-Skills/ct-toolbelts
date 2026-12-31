import type { AgentAdapter } from "./adapter-contract.ts";
import { createDeferred } from "./adapter-picker-outcomes.ts";
import type { Deferred } from "./adapter-picker-outcomes.ts";

export { createDeferred };
export type { Deferred };

export type PickerOutcomeValue = "opened" | "link-shown";
export type ReloadOutcomeValue = "reloaded" | "new-session-needed";
export type CompletionOrder = "picker-first" | "reload-first";
export type ScenarioOperation = "picker" | "reload";

export type OperationOutcome<T> =
  | { readonly status: "fulfilled"; readonly value: T }
  | { readonly status: "rejected"; readonly error: string }
  | { readonly status: "invalid"; readonly detail: string }
  | { readonly status: "unsupported"; readonly reason: string };

export type ReloadDuringPickerAdapter = Pick<
  AgentAdapter,
  "agent" | "openPicker" | "reload"
>;

export type ReloadDuringPickerOptions = {
  readonly pickerUrl?: string;
  readonly expectedOrder?: CompletionOrder;
  readonly expectedPicker?:
    PickerOutcomeValue | "rejected" | "invalid" | "unsupported";
  readonly expectedReload?:
    ReloadOutcomeValue | "rejected" | "invalid" | "unsupported";
  readonly onBothStarted?: () => void | Promise<void>;
};

export type ReloadDuringPickerResult = {
  readonly problems: readonly string[];
  readonly unsupported: readonly string[];
  readonly picker: OperationOutcome<PickerOutcomeValue>;
  readonly reload: OperationOutcome<ReloadOutcomeValue>;
  readonly settlementOrder: readonly ScenarioOperation[];
};

export type ReloadDuringPickerFixture = {
  readonly label: string;
  readonly adapter: ReloadDuringPickerAdapter;
};

export type PairedReloadDuringPickerOptions = {
  readonly pickerUrl?: string;
  readonly sessions?: readonly [
    ReloadDuringPickerOptions,
    ReloadDuringPickerOptions,
  ];
};

export type PairedReloadDuringPickerSessionResult = {
  readonly label: string;
  readonly result: ReloadDuringPickerResult;
};

export type PairedReloadDuringPickerResult = {
  readonly problems: readonly string[];
  readonly unsupported: readonly string[];
  readonly sessions: readonly [
    PairedReloadDuringPickerSessionResult,
    PairedReloadDuringPickerSessionResult,
  ];
};

export const DEFAULT_PICKER_URL = "http://127.0.0.1:1/picker";

const VALID_PICKER_RESULTS: readonly string[] = ["opened", "link-shown"];
const VALID_RELOAD_RESULTS: readonly string[] = [
  "reloaded",
  "new-session-needed",
];

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isSupport(
  value: unknown,
): value is
  { supported: true; use: unknown } | { supported: false; reason: string } {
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

function isPickerOutcomeValue(value: unknown): value is PickerOutcomeValue {
  return typeof value === "string" && VALID_PICKER_RESULTS.includes(value);
}

function isReloadOutcomeValue(value: unknown): value is ReloadOutcomeValue {
  return typeof value === "string" && VALID_RELOAD_RESULTS.includes(value);
}

function describeInvalidValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return String(value);
  } catch {
    return typeof value;
  }
}

function checkExpectedOutcome<T extends string>(
  label: "openPicker" | "reload",
  outcome: OperationOutcome<T>,
  expected: T | "rejected" | "invalid" | "unsupported" | undefined,
  problems: string[],
): void {
  if (expected === undefined) {
    if (outcome.status === "invalid") {
      problems.push(`${label} returned an invalid result`);
    } else if (outcome.status === "rejected") {
      problems.push(`${label} threw an error`);
    }
    return;
  }
  if (
    expected === "rejected" ||
    expected === "invalid" ||
    expected === "unsupported"
  ) {
    if (outcome.status !== expected) {
      problems.push(
        `${label} expected ${expected} but got ${outcome.status === "fulfilled" ? outcome.value : outcome.status}`,
      );
    }
    return;
  }
  if (outcome.status !== "fulfilled" || outcome.value !== expected) {
    const actual =
      outcome.status === "fulfilled" ? outcome.value : outcome.status;
    problems.push(`${label} expected ${expected} but got ${actual}`);
  }
}

/**
 * Exercises an adapter when a picker open and a reload request are outstanding
 * at the same time. Failures are reported without prescribing timing.
 */
export async function checkReloadDuringPicker(
  adapter: ReloadDuringPickerAdapter,
  options: ReloadDuringPickerOptions = {},
): Promise<ReloadDuringPickerResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const settlementOrder: ScenarioOperation[] = [];
  const pickerUrl = options.pickerUrl ?? DEFAULT_PICKER_URL;

  if (!adapter || typeof adapter !== "object") {
    problems.push("adapter is missing");
    return {
      problems,
      unsupported,
      picker: { status: "invalid", detail: "adapter is missing" },
      reload: { status: "invalid", detail: "adapter is missing" },
      settlementOrder,
    };
  }

  let pickerOutcome: OperationOutcome<PickerOutcomeValue> | undefined;
  let reloadOutcome: OperationOutcome<ReloadOutcomeValue> | undefined;

  let pickerTask: Promise<OperationOutcome<PickerOutcomeValue>> | undefined;
  let reloadTask: Promise<OperationOutcome<ReloadOutcomeValue>> | undefined;

  const pickerSupport: unknown = adapter.openPicker;
  if (!isSupport(pickerSupport)) {
    problems.push("openPicker is missing or malformed");
    pickerOutcome = { status: "invalid", detail: "missing or malformed" };
  } else if (!pickerSupport.supported) {
    if (pickerSupport.reason.trim().length === 0) {
      problems.push("openPicker has an empty unsupported reason");
    }
    unsupported.push(`openPicker unsupported (${pickerSupport.reason})`);
    pickerOutcome = { status: "unsupported", reason: pickerSupport.reason };
  } else if (typeof pickerSupport.use !== "function") {
    problems.push("openPicker is missing or malformed");
    pickerOutcome = { status: "invalid", detail: "missing or malformed" };
  } else {
    const usePicker = pickerSupport.use as (url: string) => unknown;
    let rawPicker: unknown;
    let threwSync = false;
    let syncError: unknown;
    try {
      rawPicker = usePicker(pickerUrl);
    } catch (error) {
      threwSync = true;
      syncError = error;
    }
    if (threwSync) {
      settlementOrder.push("picker");
      pickerTask = Promise.resolve({
        status: "rejected" as const,
        error: errorMessage(syncError),
      });
    } else {
      pickerTask = Promise.resolve(rawPicker).then(
        (value): OperationOutcome<PickerOutcomeValue> => {
          settlementOrder.push("picker");
          if (isPickerOutcomeValue(value)) {
            return { status: "fulfilled", value };
          }
          if (isReloadOutcomeValue(value)) {
            problems.push(
              `openPicker returned a reload outcome (${value}) instead of a picker outcome`,
            );
          }
          return { status: "invalid", detail: describeInvalidValue(value) };
        },
        (error): OperationOutcome<PickerOutcomeValue> => {
          settlementOrder.push("picker");
          return { status: "rejected", error: errorMessage(error) };
        },
      );
    }
  }

  const reloadSupport: unknown = adapter.reload;
  if (!isSupport(reloadSupport)) {
    problems.push("reload is missing or malformed");
    reloadOutcome = { status: "invalid", detail: "missing or malformed" };
  } else if (!reloadSupport.supported) {
    if (reloadSupport.reason.trim().length === 0) {
      problems.push("reload has an empty unsupported reason");
    }
    unsupported.push(`reload unsupported (${reloadSupport.reason})`);
    reloadOutcome = { status: "unsupported", reason: reloadSupport.reason };
  } else if (typeof reloadSupport.use !== "function") {
    problems.push("reload is missing or malformed");
    reloadOutcome = { status: "invalid", detail: "missing or malformed" };
  } else {
    const useReload = reloadSupport.use as () => unknown;
    let rawReload: unknown;
    let threwSync = false;
    let syncError: unknown;
    try {
      rawReload = useReload();
    } catch (error) {
      threwSync = true;
      syncError = error;
    }
    if (threwSync) {
      settlementOrder.push("reload");
      reloadTask = Promise.resolve({
        status: "rejected" as const,
        error: errorMessage(syncError),
      });
    } else {
      reloadTask = Promise.resolve(rawReload).then(
        (value): OperationOutcome<ReloadOutcomeValue> => {
          settlementOrder.push("reload");
          if (isReloadOutcomeValue(value)) {
            return { status: "fulfilled", value };
          }
          if (isPickerOutcomeValue(value)) {
            problems.push(
              `reload returned a picker outcome (${value}) instead of a reload outcome`,
            );
          }
          return { status: "invalid", detail: describeInvalidValue(value) };
        },
        (error): OperationOutcome<ReloadOutcomeValue> => {
          settlementOrder.push("reload");
          return { status: "rejected", error: errorMessage(error) };
        },
      );
    }
  }

  if (pickerTask && reloadTask && options.onBothStarted) {
    await options.onBothStarted();
  }

  const [resolvedPicker, resolvedReload] = await Promise.all([
    pickerTask ?? Promise.resolve(pickerOutcome!),
    reloadTask ?? Promise.resolve(reloadOutcome!),
  ]);

  checkExpectedOutcome(
    "openPicker",
    resolvedPicker,
    options.expectedPicker,
    problems,
  );
  checkExpectedOutcome(
    "reload",
    resolvedReload,
    options.expectedReload,
    problems,
  );

  if (options.expectedOrder !== undefined) {
    const expectedSequence: readonly ScenarioOperation[] =
      options.expectedOrder === "picker-first"
        ? ["picker", "reload"]
        : ["reload", "picker"];
    if (
      settlementOrder.length !== 2 ||
      settlementOrder[0] !== expectedSequence[0] ||
      settlementOrder[1] !== expectedSequence[1]
    ) {
      problems.push(
        `expected completion order ${expectedSequence.join(" then ")} but observed ${settlementOrder.length === 0 ? "none" : settlementOrder.join(" then ")}`,
      );
    }
  }

  return {
    problems,
    unsupported,
    picker: resolvedPicker,
    reload: resolvedReload,
    settlementOrder,
  };
}

/**
 * Runs the reload-during-picker scenario concurrently across two sessions of
 * the same agent to catch shared state or leaked capabilities/reasons.
 */
export async function checkPairedReloadDuringPicker(
  fixtures: readonly [ReloadDuringPickerFixture, ReloadDuringPickerFixture],
  options: PairedReloadDuringPickerOptions = {},
): Promise<PairedReloadDuringPickerResult> {
  const problems: string[] = [];
  const unsupported: string[] = [];
  const [left, right] = fixtures;

  if (left.label === right.label) {
    problems.push("instances need distinct labels");
  }
  if (left.adapter.agent !== right.adapter.agent) {
    problems.push("instances use different agents");
  }

  const leftOptions: ReloadDuringPickerOptions = {
    pickerUrl: options.pickerUrl,
    ...(options.sessions?.[0] ?? {}),
  };
  const rightOptions: ReloadDuringPickerOptions = {
    pickerUrl: options.pickerUrl,
    ...(options.sessions?.[1] ?? {}),
  };

  const [leftResult, rightResult] = await Promise.all([
    checkReloadDuringPicker(left.adapter, leftOptions),
    checkReloadDuringPicker(right.adapter, rightOptions),
  ]);

  const entries: readonly PairedReloadDuringPickerSessionResult[] = [
    { label: left.label, result: leftResult },
    { label: right.label, result: rightResult },
  ];

  for (const entry of entries) {
    for (const problem of entry.result.problems) {
      problems.push(`${entry.label}: ${problem}`);
    }
    for (const item of entry.result.unsupported) {
      unsupported.push(`${entry.label}: ${item}`);
    }
  }

  return {
    problems,
    unsupported,
    sessions: [entries[0], entries[1]],
  };
}
