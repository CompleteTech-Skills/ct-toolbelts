import { pinBelt } from "./adapter-contract.ts";
import type {
  AgentAdapter,
  ContextReport,
  Pin,
  PinDelivery,
  RoundEnd,
} from "./adapter-contract.ts";

type CheckOptions = {
  endRound?: () => void;
  // Both hooks must observe the same isolated environment used by the adapter.
  // The append-only log records every write, including removed or overwritten files.
  inspectServerPins?: () => Promise<readonly Pin[]>;
  inspectPinWrites?: () => Promise<
    readonly ({ by: "server" } | { by: "folder"; folder: string })[]
  >;
};

const parts = [
  "openPicker",
  "contextSize",
  "rounds",
  "pinning",
  "reload",
  "presence",
] as const;

type Part = (typeof parts)[number];

type PinningMethods = {
  select: (pin: Pin) => Promise<PinDelivery>;
  deliver: (pin: Pin, destination: PinDelivery) => Promise<void>;
};

type ValidatedCapability<T> =
  | { supported: true; receiver: object; use: T }
  | { supported: false; reason: string };

type CapabilityMap = {
  openPicker?: ValidatedCapability<
    (url: string) => Promise<"opened" | "link-shown">
  >;
  contextSize?: ValidatedCapability<() => Promise<ContextReport>>;
  rounds?: ValidatedCapability<
    (onEnd: (event: RoundEnd) => void) => () => void
  >;
  pinning?: ValidatedCapability<PinningMethods>;
  reload?: ValidatedCapability<
    () => Promise<"reloaded" | "new-session-needed">
  >;
  presence?: ValidatedCapability<
    () => Promise<"present" | "absent" | "unknown">
  >;
};

function readCapability(
  adapter: AgentAdapter,
  part: Part,
  problems: string[],
): ValidatedCapability<unknown> | undefined {
  let value: unknown;
  try {
    value = adapter[part];
  } catch {
    problems.push(`${part} threw while reading declaration`);
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    problems.push(`${part} is missing or malformed`);
    return undefined;
  }
  let supported: unknown;
  try {
    supported = (value as { supported?: unknown }).supported;
  } catch {
    problems.push(`${part} threw while reading declaration`);
    return undefined;
  }
  if (supported === false) {
    let reason: unknown;
    try {
      reason = (value as { reason?: unknown }).reason;
    } catch {
      problems.push(`${part} threw while reading declaration`);
      return undefined;
    }
    if (typeof reason !== "string") {
      problems.push(`${part} is missing or malformed`);
      return undefined;
    }
    if (reason.trim().length === 0) {
      problems.push(`${part} has an empty unsupported reason`);
      return undefined;
    }
    return { supported: false, reason };
  }
  if (supported !== true) {
    problems.push(`${part} is missing or malformed`);
    return undefined;
  }
  let use: unknown;
  try {
    use = (value as { use?: unknown }).use;
  } catch {
    problems.push(`${part} threw while reading declaration`);
    return undefined;
  }
  if (part === "pinning") {
    if (typeof use !== "object" || use === null) {
      problems.push(`${part} is missing or malformed`);
      return undefined;
    }
    let select: unknown;
    let deliver: unknown;
    try {
      select = (use as { select?: unknown }).select;
      deliver = (use as { deliver?: unknown }).deliver;
    } catch {
      problems.push(`${part} threw while reading declaration`);
      return undefined;
    }
    if (typeof select !== "function" || typeof deliver !== "function") {
      problems.push(`${part} is missing or malformed`);
      return undefined;
    }
    return {
      supported: true,
      receiver: use,
      use: {
        select: select as PinningMethods["select"],
        deliver: deliver as PinningMethods["deliver"],
      },
    };
  }
  if (typeof use !== "function") {
    problems.push(`${part} is missing or malformed`);
    return undefined;
  }
  return { supported: true, receiver: value, use };
}

function isContextReport(value: unknown): value is ContextReport {
  if (typeof value !== "object" || value === null) return false;
  const report = value as ContextReport;
  return [report.totalWindow, report.freeSpace].every(
    (n) =>
      n === null || (typeof n === "number" && Number.isFinite(n) && n >= 0),
  );
}

export async function checkAdapter(
  adapter: AgentAdapter,
  options: CheckOptions = {},
): Promise<string[]> {
  const problems: string[] = [];
  if (!adapter || typeof adapter !== "object") return ["adapter is missing"];
  let agent: AgentAdapter["agent"] | undefined;
  let agentReadable = true;
  try {
    agent = adapter.agent;
  } catch {
    agentReadable = false;
    problems.push("agent threw while reading declaration");
  }
  if (
    agentReadable &&
    !["claude-code", "codex", "antigravity", "pi"].includes(agent as string)
  ) {
    problems.push("agent is missing or invalid");
  }

  const capabilities: CapabilityMap = {};
  for (const part of parts) {
    const validated = readCapability(adapter, part, problems);
    if (validated) {
      (capabilities as Record<Part, ValidatedCapability<unknown>>)[part] =
        validated;
    }
  }

  const picker = capabilities.openPicker;
  if (picker && picker.supported) {
    try {
      const result = await picker.use.call(
        picker.receiver,
        "http://127.0.0.1:1/",
      );
      if (result !== "opened" && result !== "link-shown") {
        problems.push("openPicker returned an invalid result");
      }
    } catch {
      problems.push("openPicker threw an error");
    }
  }

  const context = capabilities.contextSize;
  if (context && context.supported) {
    try {
      if (!isContextReport(await context.use.call(context.receiver))) {
        problems.push("contextSize returned invalid values");
      }
    } catch {
      problems.push("contextSize threw an error");
    }
  }

  const rounds = capabilities.rounds;
  if (rounds && rounds.supported) {
    if (!options.endRound) {
      problems.push("rounds needs an endRound trigger to be checked");
    } else {
      let phase: "subscribing" | "round-1" | "round-2" | "unsubscribed" =
        "subscribing";
      const phaseCalls = {
        subscribing: 0,
        "round-1": 0,
        "round-2": 0,
        unsubscribed: 0,
      };
      let unsubscribe: (() => void) | undefined;
      let cleaned = false;
      try {
        unsubscribe = rounds.use.call(rounds.receiver, (event: RoundEnd) => {
          phaseCalls[phase]++;
          if (
            !event ||
            typeof event !== "object" ||
            typeof event.sessionId !== "string" ||
            !event.sessionId.trim()
          ) {
            problems.push(
              phase === "subscribing"
                ? "round listener received an invalid event during subscription"
                : phase === "unsubscribed"
                  ? "round listener received an invalid event after unsubscribing"
                  : `round listener received an invalid event on ${phase}`,
            );
          }
        });
        if (phaseCalls.subscribing > 0) {
          problems.push("round listener was called during subscription");
        }
        if (typeof unsubscribe !== "function") {
          problems.push("rounds did not return an unsubscribe function");
        } else {
          phase = "round-1";
          options.endRound();
          if (phaseCalls["round-1"] !== 1) {
            problems.push(
              `round listener was not called exactly once on round-1 (got ${phaseCalls["round-1"]})`,
            );
          }

          phase = "round-2";
          options.endRound();
          if (phaseCalls["round-2"] !== 1) {
            problems.push(
              `round listener was not called exactly once on round-2 (got ${phaseCalls["round-2"]})`,
            );
          }

          phase = "unsubscribed";
          cleaned = true;
          unsubscribe();
          options.endRound();
          if (phaseCalls.unsubscribed !== 0) {
            problems.push("round listener was called after unsubscribing");
          }
        }
      } catch {
        problems.push("rounds threw an error");
      } finally {
        try {
          if (!cleaned && typeof unsubscribe === "function") unsubscribe();
        } catch {
          problems.push("round unsubscribe threw an error");
        }
      }
    }
  }

  const pinning = capabilities.pinning;
  if (pinning && pinning.supported && agentReadable) {
    const validatedAgent = agent as AgentAdapter["agent"];
    const pin: Pin = {
      belt: "adapter-test-belt",
      agent: validatedAgent,
      project: "/adapter-test-project",
    };
    const expected = { ...pin };
    const methods = pinning.use;
    if (!options.inspectServerPins || !options.inspectPinWrites) {
      problems.push(
        "pinning needs isolated server and write inspection hooks to be checked",
      );
    } else {
      const inspectPinWrites = options.inspectPinWrites;
      const unused = {
        supported: false as const,
        reason: "not used by pinning check",
      };
      try {
        const before = await options.inspectServerPins();
        if (before.length !== 0) {
          problems.push("pinning test server is not empty");
        }
        if ((await inspectPinWrites()).length !== 0) {
          problems.push("pinning test write log is not empty");
        }
        let selected: unknown;
        let delivered = 0;
        const checkedAdapter: AgentAdapter = {
          agent: validatedAgent,
          openPicker: unused,
          contextSize: unused,
          rounds: unused,
          reload: unused,
          presence: unused,
          pinning: {
            supported: true,
            use: {
              select: async (received) => {
                if (
                  received.belt !== expected.belt ||
                  received.agent !== expected.agent ||
                  received.project !== expected.project
                ) {
                  problems.push("pinning selection received an invalid pin");
                }
                try {
                  selected = await methods.select.call(
                    pinning.receiver,
                    received,
                  );
                } finally {
                  if ((await inspectPinWrites()).length !== 0) {
                    problems.push("pinning selection wrote to the environment");
                  }
                }
                if (
                  received.belt !== expected.belt ||
                  received.agent !== expected.agent ||
                  received.project !== expected.project
                ) {
                  problems.push("pinning selection changed the pin");
                }
                return selected as Awaited<ReturnType<typeof methods.select>>;
              },
              deliver: async (received, destination) => {
                delivered++;
                if (
                  received.belt !== expected.belt ||
                  received.agent !== expected.agent ||
                  received.project !== expected.project ||
                  destination.by !== "server"
                ) {
                  problems.push("pinning delivery received invalid arguments");
                }
                await methods.deliver.call(
                  pinning.receiver,
                  received,
                  destination,
                );
              },
            },
          },
        };
        let result: Awaited<ReturnType<typeof pinBelt>>;
        try {
          result = await pinBelt(checkedAdapter, pin);
        } finally {
          const writes = await inspectPinWrites();
          if (writes.some((write) => write.by !== "server")) {
            problems.push("pinning wrote to an unintended folder");
          }
          if (
            delivered === 1 &&
            writes.filter((write) => write.by === "server").length !== 1
          ) {
            problems.push("pinning did not record exactly one server write");
          }
        }
        if (result.by === "server") {
          const stored = await options.inspectServerPins();
          if (
            stored.length !== 1 ||
            stored[0]?.belt !== expected.belt ||
            stored[0]?.agent !== expected.agent ||
            stored[0]?.project !== expected.project
          ) {
            problems.push(
              "pinning did not store the synthetic pin on the server",
            );
          }
        }
        if (
          !selected ||
          typeof selected !== "object" ||
          !("by" in selected) ||
          selected.by !== "server" ||
          result.by !== "server" ||
          delivered !== 1
        ) {
          problems.push(
            "pinning selected an invalid or unverified destination",
          );
        }
      } catch {
        problems.push("pinning threw an error");
      }
    }
  }

  const reload = capabilities.reload;
  if (reload && reload.supported) {
    try {
      const result = await reload.use.call(reload.receiver);
      if (result !== "reloaded" && result !== "new-session-needed") {
        problems.push("reload returned an invalid result");
      }
    } catch {
      problems.push("reload threw an error");
    }
  }

  const presence = capabilities.presence;
  if (presence && presence.supported) {
    try {
      const result = await presence.use.call(presence.receiver);
      if (!["present", "absent", "unknown"].includes(result)) {
        problems.push("presence returned an invalid result");
      }
    } catch {
      problems.push("presence threw an error");
    }
  }

  return problems;
}
