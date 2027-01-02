import type { AgentAdapter } from "./adapter-contract.ts";

export type PickerOpenObservation =
  | { readonly status: "opened" }
  | { readonly status: "link-shown" }
  | { readonly status: "unsupported"; readonly reason: string }
  | { readonly status: "rejected"; readonly error: string }
  | { readonly status: "invalid" };

export type PresenceObservation =
  | {
      readonly status: "observed";
      readonly presence: "present" | "absent" | "unknown";
    }
  | { readonly status: "unsupported"; readonly reason: string }
  | { readonly status: "rejected"; readonly error: string }
  | { readonly status: "invalid" };

export type PickerPresenceCheck = {
  readonly open: PickerOpenObservation;
  readonly whileOpening: PresenceObservation;
  readonly afterOpen: PresenceObservation;
};

export type Deferred<T> = {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function isPresence(value: unknown): value is "present" | "absent" | "unknown" {
  return value === "present" || value === "absent" || value === "unknown";
}

async function readPresence(
  adapter: AgentAdapter,
): Promise<PresenceObservation> {
  const support: unknown = adapter?.presence;
  if (
    typeof support !== "object" ||
    support === null ||
    !("supported" in support)
  ) {
    return { status: "invalid" };
  }
  if (support.supported === false) {
    const reason = "reason" in support ? support.reason : undefined;
    return typeof reason === "string"
      ? { status: "unsupported", reason }
      : { status: "invalid" };
  }
  if (
    support.supported !== true ||
    !("use" in support) ||
    typeof support.use !== "function"
  ) {
    return { status: "invalid" };
  }
  try {
    const result: unknown = await support.use();
    return isPresence(result)
      ? { status: "observed", presence: result }
      : { status: "invalid" };
  } catch (error) {
    return { status: "rejected", error: errorMessage(error) };
  }
}

async function openPicker(
  adapter: AgentAdapter,
  url: string,
): Promise<PickerOpenObservation> {
  const support: unknown = adapter?.openPicker;
  if (
    typeof support !== "object" ||
    support === null ||
    !("supported" in support)
  ) {
    return { status: "invalid" };
  }
  if (support.supported === false) {
    const reason = "reason" in support ? support.reason : undefined;
    return typeof reason === "string"
      ? { status: "unsupported", reason }
      : { status: "invalid" };
  }
  if (
    support.supported !== true ||
    !("use" in support) ||
    typeof support.use !== "function"
  ) {
    return { status: "invalid" };
  }
  try {
    const result: unknown = await support.use(url);
    return result === "opened" || result === "link-shown"
      ? { status: result }
      : { status: "invalid" };
  } catch (error) {
    return { status: "rejected", error: errorMessage(error) };
  }
}

/** Observe presence once while a picker open is pending, then once after it settles. */
export async function checkPresenceDuringPickerOpen(
  adapter: AgentAdapter,
  url: string,
): Promise<PickerPresenceCheck> {
  const opening = openPicker(adapter, url);
  const whileOpening = await readPresence(adapter);
  const open = await opening;
  const afterOpen = await readPresence(adapter);
  return { open, whileOpening, afterOpen };
}

export function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
