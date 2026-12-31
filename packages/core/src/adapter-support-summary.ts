import type {
  AgentAdapter,
  AgentId,
} from "../../adapters/src/adapter-contract.ts";

export const ADAPTER_AGENT_IDS: readonly AgentId[] = Object.freeze([
  "claude-code",
  "codex",
  "antigravity",
  "pi",
]);

export const ADAPTER_CAPABILITIES = Object.freeze([
  "openPicker",
  "contextSize",
  "rounds",
  "pinning",
  "reload",
  "presence",
] as const);

export type AdapterCapability = (typeof ADAPTER_CAPABILITIES)[number];

export type CapabilitySummary =
  | {
      readonly capability: AdapterCapability;
      readonly supported: true;
      readonly status: "available";
      readonly queried: false;
      readonly reason: null;
    }
  | {
      readonly capability: AdapterCapability;
      readonly supported: false;
      readonly status: "unsupported";
      readonly queried: false;
      readonly reason: string;
    };

export type UnavailableReasonEntry = {
  readonly capability: AdapterCapability;
  readonly reason: string;
};

export type AdapterSupportSummary = {
  readonly agent: AgentId;
  readonly capabilities: Readonly<Record<AdapterCapability, CapabilitySummary>>;
  readonly available: readonly AdapterCapability[];
  readonly unavailable: readonly AdapterCapability[];
  readonly reasons: readonly UnavailableReasonEntry[];
};

export type CapabilityChangeKind =
  "unchanged" | "became-available" | "became-unavailable" | "reason-changed";

export type CapabilityChange = {
  readonly capability: AdapterCapability;
  readonly change: CapabilityChangeKind;
  readonly before: CapabilitySummary;
  readonly after: CapabilitySummary;
};

export type AdapterSupportComparison = {
  readonly agentChanged: boolean;
  readonly beforeAgent: AgentId;
  readonly afterAgent: AgentId;
  readonly hasChanges: boolean;
  readonly changes: readonly CapabilityChange[];
  readonly unchanged: readonly AdapterCapability[];
  readonly entries: Readonly<Record<AdapterCapability, CapabilityChange>>;
};

function isAgentId(value: unknown): value is AgentId {
  return (
    typeof value === "string" &&
    (ADAPTER_AGENT_IDS as readonly string[]).includes(value)
  );
}

function summarizeCapability(
  capability: AdapterCapability,
  support: unknown,
): CapabilitySummary {
  if (
    typeof support !== "object" ||
    support === null ||
    !("supported" in support)
  ) {
    throw new TypeError(`${capability} declaration is missing or malformed`);
  }

  const declaration = support as {
    supported?: unknown;
    use?: unknown;
    reason?: unknown;
  };

  if (declaration.supported === true) {
    if (capability === "pinning") {
      const methods = declaration.use as {
        select?: unknown;
        deliver?: unknown;
      } | null;
      if (
        typeof methods !== "object" ||
        methods === null ||
        typeof methods.select !== "function" ||
        typeof methods.deliver !== "function"
      ) {
        throw new TypeError("pinning declaration is missing select or deliver");
      }
    } else if (typeof declaration.use !== "function") {
      throw new TypeError(`${capability} declaration must provide a function`);
    }

    return Object.freeze({
      capability,
      supported: true,
      status: "available",
      queried: false,
      reason: null,
    });
  }

  if (declaration.supported === false) {
    if (
      typeof declaration.reason !== "string" ||
      declaration.reason.trim().length === 0
    ) {
      throw new TypeError(
        `${capability} unsupported declaration needs a non-empty reason`,
      );
    }

    return Object.freeze({
      capability,
      supported: false,
      status: "unsupported",
      queried: false,
      reason: declaration.reason,
    });
  }

  throw new TypeError(`${capability} declaration is missing or malformed`);
}

function cloneCapabilitySummary(summary: CapabilitySummary): CapabilitySummary {
  if (summary.supported) {
    return Object.freeze({
      capability: summary.capability,
      supported: true,
      status: "available",
      queried: false,
      reason: null,
    });
  }
  return Object.freeze({
    capability: summary.capability,
    supported: false,
    status: "unsupported",
    queried: false,
    reason: summary.reason,
  });
}

/**
 * Reads the six Support declarations on an AgentAdapter without invoking any
 * capability and returns an immutable, independently retained summary snapshot.
 */
export function summarizeAdapterSupport(
  adapter: AgentAdapter,
): AdapterSupportSummary {
  if (typeof adapter !== "object" || adapter === null) {
    throw new TypeError("adapter must be an object");
  }
  const agent: unknown = adapter.agent;
  if (!isAgentId(agent)) {
    throw new TypeError(
      "adapter agent must be one of claude-code, codex, antigravity, pi",
    );
  }

  const capabilities = {} as Record<AdapterCapability, CapabilitySummary>;
  const available: AdapterCapability[] = [];
  const unavailable: AdapterCapability[] = [];
  const reasons: UnavailableReasonEntry[] = [];

  for (const capability of ADAPTER_CAPABILITIES) {
    const raw: unknown = adapter[capability];
    const entry = summarizeCapability(capability, raw);
    capabilities[capability] = entry;
    if (entry.supported) {
      available.push(capability);
    } else {
      unavailable.push(capability);
      reasons.push(Object.freeze({ capability, reason: entry.reason }));
    }
  }

  return Object.freeze({
    agent,
    capabilities: Object.freeze(capabilities),
    available: Object.freeze(available),
    unavailable: Object.freeze(unavailable),
    reasons: Object.freeze(reasons),
  });
}

/**
 * Compares two previously captured adapter support summaries so a reviewer can
 * see what changed after reopening a session.
 */
export function compareAdapterSupportSummaries(
  before: AdapterSupportSummary,
  after: AdapterSupportSummary,
): AdapterSupportComparison {
  const entries = {} as Record<AdapterCapability, CapabilityChange>;
  const changes: CapabilityChange[] = [];
  const unchanged: AdapterCapability[] = [];

  for (const capability of ADAPTER_CAPABILITIES) {
    const left = cloneCapabilitySummary(before.capabilities[capability]);
    const right = cloneCapabilitySummary(after.capabilities[capability]);

    let change: CapabilityChangeKind = "unchanged";
    if (!left.supported && right.supported) {
      change = "became-available";
    } else if (left.supported && !right.supported) {
      change = "became-unavailable";
    } else if (
      !left.supported &&
      !right.supported &&
      left.reason !== right.reason
    ) {
      change = "reason-changed";
    }

    const record: CapabilityChange = Object.freeze({
      capability,
      change,
      before: left,
      after: right,
    });
    entries[capability] = record;
    if (change === "unchanged") {
      unchanged.push(capability);
    } else {
      changes.push(record);
    }
  }

  const agentChanged = before.agent !== after.agent;
  return Object.freeze({
    agentChanged,
    beforeAgent: before.agent,
    afterAgent: after.agent,
    hasChanges: agentChanged || changes.length > 0,
    changes: Object.freeze(changes),
    unchanged: Object.freeze(unchanged),
    entries: Object.freeze(entries),
  });
}
