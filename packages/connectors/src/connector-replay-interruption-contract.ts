import {
  UnexpectedRequestError,
  type FetchLike,
} from "./connector-contract.ts";

export type ReplayInterruptionFixtureOptions = {
  url: string;
  status: number;
  body: unknown;
  pause?: "before-response" | "during-body";
  headers?: Record<string, string>;
};

export type ReplayInterruptionFixture = {
  fetch: FetchLike;
  release: () => void;
  readonly requestsStarted: readonly string[];
  readonly requestsSettled: readonly {
    url: string;
    outcome: "completed" | "aborted";
  }[];
};

/** Creates one deterministic synthetic exchange with an optional abortable gate. */
export function createReplayInterruptionFixture(
  options: ReplayInterruptionFixtureOptions,
): ReplayInterruptionFixture {
  const expectedUrl = new URL(options.url).href;
  const requestsStarted: string[] = [];
  const requestsSettled: {
    url: string;
    outcome: "completed" | "aborted";
  }[] = [];
  let openGate: (() => void) | undefined;
  let gateOpened = options.pause === undefined;
  const gate = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  const release = (): void => {
    gateOpened = true;
    openGate?.();
  };

  const fetch: FetchLike = async (url, init) => {
    let matchesUrl = false;
    try {
      matchesUrl = new URL(url).href === expectedUrl;
    } catch {
      // Invalid request URLs are unexpected fixture requests too.
    }
    if (init.method !== "GET" || !matchesUrl) {
      throw new UnexpectedRequestError(
        "Replay fixture received an unexpected request.",
      );
    }
    requestsStarted.push(expectedUrl);
    let finished = false;
    const settle = (outcome: "completed" | "aborted"): void => {
      if (finished) return;
      finished = true;
      requestsSettled.push({ url: expectedUrl, outcome });
    };

    const waitAtGate = async (): Promise<void> => {
      if (gateOpened) return;
      const signal = init.signal;
      if (signal?.aborted) {
        settle("aborted");
        throw signal.reason;
      }
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          settle("aborted");
          reject(signal?.reason);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      try {
        await Promise.race([gate, aborted]);
      } finally {
        if (onAbort) signal?.removeEventListener("abort", onAbort);
      }
      if (init.signal?.aborted) {
        settle("aborted");
        throw init.signal.reason;
      }
    };

    if (options.pause === "before-response") {
      try {
        await waitAtGate();
      } catch (error) {
        settle("aborted");
        throw error;
      }
    }
    return {
      status: options.status,
      headers: {
        get: (name) => {
          const entry = Object.entries(options.headers ?? {}).find(
            ([key]) => key.toLowerCase() === name.toLowerCase(),
          );
          return entry?.[1] ?? null;
        },
      },
      text: async () => {
        if (options.pause === "during-body") {
          try {
            await waitAtGate();
          } catch (error) {
            settle("aborted");
            throw error;
          }
        }
        if (init.signal?.aborted) {
          settle("aborted");
          throw init.signal.reason;
        }
        settle("completed");
        return JSON.stringify(options.body);
      },
    };
  };

  return {
    fetch,
    release,
    requestsStarted,
    requestsSettled,
  };
}
