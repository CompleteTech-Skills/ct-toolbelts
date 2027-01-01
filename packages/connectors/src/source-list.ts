export type ConnectorType =
  "skillsmp" | "skills.sh" | "skills-directory" | "lobehub" | "agentskill.sh";

export type SourceEntry = {
  id: string;
  name: string;
  connector: ConnectorType;
  // Syntax validation alone cannot establish a public destination. Before a
  // connector uses this origin, it must resolve the host for each connection,
  // reject non-public addresses (including mapped addresses), and pin the
  // connection to a checked address while verifying TLS for the original host.
  // Disable redirects or repeat these checks for each redirect; do not use a
  // proxy that resolves the destination outside this enforcement. No connector
  // transport is implemented here, so callers must supply that protection.
  baseUrl: string;
  enabled: boolean;
  saveResults: boolean;
  dailyLimit?: number;
};

export type SourceList = {
  format: 1;
  revision: number;
  sources: SourceEntry[];
};
export type SourceState = {
  list: SourceList;
  waiting: SourceEntry[];
  // Remote availability is kept apart from the caller's local opt-in.
  lobehubAvailability?: Record<string, boolean>;
};
export type SourceNotice = {
  kind:
    | "new-source"
    | "address-changed"
    | "removed"
    | "update-failed"
    | "save-failed";
  id?: string;
  message: string;
};

const CONNECTORS = new Set<ConnectorType>([
  "skillsmp",
  "skills.sh",
  "skills-directory",
  "lobehub",
  "agentskill.sh",
]);

export const BUILT_IN_SOURCES: SourceList = {
  format: 1,
  revision: 1,
  sources: [
    {
      id: "skillsmp",
      name: "SkillsMP",
      connector: "skillsmp",
      baseUrl: "https://skillsmp.com",
      enabled: true,
      saveResults: false,
      dailyLimit: 50,
    },
    {
      id: "skills.sh",
      name: "skills.sh",
      connector: "skills.sh",
      baseUrl: "https://skills.sh",
      enabled: true,
      saveResults: true,
    },
    {
      id: "skills-directory",
      name: "Skills Directory",
      connector: "skills-directory",
      baseUrl: "https://www.skillsdirectory.com",
      enabled: true,
      saveResults: false,
    },
    {
      id: "lobehub",
      name: "LobeHub",
      connector: "lobehub",
      baseUrl: "https://market.lobehub.com",
      enabled: false,
      saveResults: false,
    },
    {
      id: "agentskill.sh",
      name: "agentskill.sh",
      connector: "agentskill.sh",
      baseUrl: "https://agentskill.sh",
      enabled: true,
      saveResults: false,
    },
  ],
};

export const SOURCE_LIST_URL =
  "https://raw.githubusercontent.com/CompleteTech-Skills/ct-toolbelts/main/packages/connectors/src/sources.json";

const hasOnlyKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

export function validateSource(value: unknown): SourceEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Source must be an object");
  }
  const source = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(source, [
      "id",
      "name",
      "connector",
      "baseUrl",
      "enabled",
      "saveResults",
      "dailyLimit",
    ]) ||
    typeof source.id !== "string" ||
    source.id.length === 0 ||
    typeof source.name !== "string" ||
    source.name.length === 0 ||
    typeof source.connector !== "string" ||
    !CONNECTORS.has(source.connector as ConnectorType) ||
    typeof source.baseUrl !== "string" ||
    typeof source.enabled !== "boolean" ||
    typeof source.saveResults !== "boolean" ||
    (source.dailyLimit !== undefined &&
      (!Number.isSafeInteger(source.dailyLimit) ||
        (source.dailyLimit as number) <= 0))
  ) {
    throw new Error("Invalid source entry");
  }
  let url: URL;
  try {
    url = new URL(source.baseUrl);
  } catch {
    throw new Error("Source baseUrl must be a bare HTTPS origin");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
  const ipv6 = host.includes(":");
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.origin !== source.baseUrl ||
    !host.includes(".") ||
    host === "local" ||
    host.endsWith(".local") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    ipv4 ||
    ipv6
  ) {
    throw new Error("Source baseUrl must be a public bare HTTPS origin");
  }
  return { ...source } as SourceEntry;
}

export function parseSourceList(text: string): SourceList {
  return parseList(text, true);
}

function parseList(text: string, limitSize: boolean): SourceList {
  if (limitSize && new TextEncoder().encode(text).byteLength > 64 * 1024) {
    throw new Error("Source list exceeds 64 KiB");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Source list is not valid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Source list must be an object");
  }
  const list = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(list, ["format", "revision", "sources"]) ||
    list.format !== 1 ||
    !Number.isSafeInteger(list.revision) ||
    (list.revision as number) < 0 ||
    !Array.isArray(list.sources)
  ) {
    throw new Error("Invalid source list");
  }
  const sources = list.sources.map(validateSource);
  const ids = new Set<string>();
  for (const source of sources) {
    if (ids.has(source.id))
      throw new Error(`Duplicate source id: ${source.id}`);
    ids.add(source.id);
  }
  return { format: 1, revision: list.revision as number, sources };
}

function sameEntry(left: SourceEntry, right: SourceEntry): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.connector === right.connector &&
    left.baseUrl === right.baseUrl &&
    left.enabled === right.enabled &&
    left.saveResults === right.saveResults &&
    left.dailyLimit === right.dailyLimit
  );
}

function withOptIns(
  state: SourceState,
  optIns: ReadonlySet<string>,
): SourceState {
  const availability = { ...state.lobehubAvailability };
  const sources = state.list.sources.map((source) => {
    if (source.connector !== "lobehub") return { ...source };
    const available = availability[source.id] ?? source.enabled;
    availability[source.id] = available;
    return { ...source, enabled: available && optIns.has(source.id) };
  });
  const { lobehubAvailability: _availability, ...rest } = state;
  return {
    ...rest,
    list: { ...state.list, sources },
    ...(Object.keys(availability).length
      ? { lobehubAvailability: availability }
      : {}),
  };
}

export function applySourceUpdate(
  state: SourceState,
  update: SourceList,
  optIns: ReadonlySet<string> = new Set(),
): { state: SourceState; notices: SourceNotice[] } {
  state = withOptIns(state, optIns);
  if (update.revision <= state.list.revision) {
    return { state, notices: [] };
  }
  const notices: SourceNotice[] = [];
  const current = new Map(
    state.list.sources.map((source) => [source.id, source]),
  );
  const priorWaiting = new Map(
    state.waiting.map((source) => [source.id, source]),
  );
  const waiting: SourceEntry[] = [];
  const sources: SourceEntry[] = [];
  const availability: Record<string, boolean> = {};
  for (const next of update.sources) {
    const old = current.get(next.id);
    if (!old) {
      waiting.push({ ...next });
      const prior = priorWaiting.get(next.id);
      if (!prior || !sameEntry(prior, next)) {
        notices.push({
          kind: "new-source",
          id: next.id,
          message: `New source ${next.name} is waiting for approval.`,
        });
      }
    } else if (
      old.baseUrl !== next.baseUrl ||
      old.connector !== next.connector
    ) {
      const limit =
        old.dailyLimit === undefined
          ? next.dailyLimit
          : next.dailyLimit === undefined
            ? old.dailyLimit
            : Math.min(old.dailyLimit, next.dailyLimit);
      sources.push({
        ...old,
        enabled: next.enabled,
        saveResults: old.saveResults && next.saveResults,
        ...(limit === undefined ? {} : { dailyLimit: limit }),
      });
      if (old.connector === "lobehub") availability[old.id] = next.enabled;
      waiting.push({ ...next });
      const prior = priorWaiting.get(next.id);
      if (!prior || !sameEntry(prior, next)) {
        notices.push({
          kind: "address-changed",
          id: next.id,
          message: `Address or connector changed for ${next.name}; approval is required.`,
        });
      }
    } else {
      sources.push({ ...next });
      if (next.connector === "lobehub") availability[next.id] = next.enabled;
    }
  }
  for (const old of state.list.sources) {
    if (!update.sources.some((entry) => entry.id === old.id)) {
      notices.push({
        kind: "removed",
        id: old.id,
        message: `Source ${old.name} was removed.`,
      });
    }
  }
  return {
    state: withOptIns(
      {
        list: { format: 1, revision: update.revision, sources },
        waiting,
        lobehubAvailability: availability,
      },
      optIns,
    ),
    notices,
  };
}

export function acceptSource(
  state: SourceState,
  id: string,
  optIns: ReadonlySet<string> = new Set(),
): SourceState {
  const accepted = state.waiting.find((source) => source.id === id);
  if (!accepted) return withOptIns(state, optIns);
  const availability = { ...state.lobehubAvailability };
  if (accepted.connector === "lobehub") availability[id] = accepted.enabled;
  else delete availability[id];
  return withOptIns(
    {
      list: {
        format: 1,
        revision: state.list.revision,
        sources: [
          ...state.list.sources.filter((source) => source.id !== id),
          { ...accepted },
        ],
      },
      waiting: state.waiting
        .filter((source) => source.id !== id)
        .map((source) => ({ ...source })),
      lobehubAvailability: availability,
    },
    optIns,
  );
}

function parseSavedState(text: string): SourceState {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid saved state");
  const saved = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(saved, ["list", "waiting", "lobehubAvailability"]) ||
    !Array.isArray(saved.waiting)
  ) {
    const list = parseSourceList(text);
    // Only the original built-in list has a disabled flag that represents a
    // local default rather than a remote availability decision.
    const isBuiltIn =
      list.revision === BUILT_IN_SOURCES.revision &&
      list.sources.length === BUILT_IN_SOURCES.sources.length &&
      list.sources.every((source) =>
        BUILT_IN_SOURCES.sources.some((builtIn) => sameEntry(source, builtIn)),
      );
    return {
      list,
      waiting: [],
      ...(isBuiltIn
        ? {
            lobehubAvailability: Object.fromEntries(
              list.sources
                .filter((source) => source.connector === "lobehub")
                .map((source) => [source.id, true]),
            ),
          }
        : {}),
    };
  }
  const list = parseList(JSON.stringify(saved.list), false);
  const waitingList = parseList(
    JSON.stringify({
      format: 1,
      revision: list.revision,
      sources: saved.waiting,
    }),
    false,
  );
  const availability = saved.lobehubAvailability;
  if (
    availability !== undefined &&
    (!availability ||
      typeof availability !== "object" ||
      Array.isArray(availability) ||
      Object.values(availability).some((value) => typeof value !== "boolean"))
  )
    throw new Error("Invalid availability");
  return {
    list,
    waiting: waitingList.sources,
    lobehubAvailability: availability as Record<string, boolean> | undefined,
  };
}

function equalState(left: SourceState, right: SourceState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function fetchTextWithSignal(
  fetchText: (url: string, signal?: AbortSignal) => Promise<string>,
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!signal) return fetchText(url);
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ?? new Error("Source update cancelled"),
    );
  }
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal.reason ?? new Error("Source update cancelled"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    let pending: Promise<string>;
    try {
      pending = Promise.resolve(fetchText(url, signal));
    } catch (error) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
      return;
    }
    pending.then(
      (text) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(text);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

export async function loadSources(options: {
  readSaved(): Promise<string | undefined>;
  save(text: string): Promise<void>;
  fetchText?: (url: string, signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
  // Supply only IDs the user explicitly opted into after registration is explained.
  lobehubOptIns?: ReadonlySet<string>;
}): Promise<{ state: SourceState; notices: SourceNotice[] }> {
  const builtIn = parseSourceList(JSON.stringify(BUILT_IN_SOURCES));
  // The built-in disabled flag is a local default, not a remote disable.
  const builtInUpdate: SourceList = {
    ...builtIn,
    sources: builtIn.sources.map((source) =>
      source.connector === "lobehub" ? { ...source, enabled: true } : source,
    ),
  };
  const freshState = (): SourceState => ({
    list: structuredClone(builtIn),
    waiting: [],
    lobehubAvailability: Object.fromEntries(
      builtIn.sources
        .filter((source) => source.connector === "lobehub")
        .map((source) => [source.id, true]),
    ),
  });
  let state: SourceState;
  let damagedSavedState = false;
  let readFailed = false;
  const notices: SourceNotice[] = [];
  let saved: string | undefined;
  try {
    saved = await options.readSaved();
  } catch {
    readFailed = true;
    notices.push({
      kind: "update-failed",
      message:
        "Saved sources could not be read; the built-in list is in use for this session.",
    });
  }
  try {
    state = saved === undefined ? freshState() : parseSavedState(saved);
  } catch {
    damagedSavedState = true;
    state = freshState();
  }
  const optIns = options.lobehubOptIns ?? new Set<string>();
  state = withOptIns(state, optIns);
  const beforeUpdates = structuredClone(state);
  const builtInResult = applySourceUpdate(state, builtInUpdate, optIns);
  state = builtInResult.state;
  notices.push(...builtInResult.notices);
  if (options.fetchText) {
    try {
      const fetched = parseSourceList(
        await fetchTextWithSignal(
          options.fetchText,
          SOURCE_LIST_URL,
          options.signal,
        ),
      );
      const result = applySourceUpdate(state, fetched, optIns);
      state = result.state;
      notices.push(...result.notices);
    } catch {
      notices.push({
        kind: "update-failed",
        message:
          "The source update could not be loaded; the last good list is in use.",
      });
    }
  }
  if (!readFailed && (damagedSavedState || !equalState(beforeUpdates, state))) {
    try {
      await options.save(JSON.stringify(state));
    } catch {
      notices.push({
        kind: "save-failed",
        message: damagedSavedState
          ? "Saved sources could not be repaired; the in-memory list and any pending changes are in use for this session only and were not saved."
          : "The updated source list could not be saved; the in-memory list and any pending changes are in use for this session only and were not saved.",
      });
    }
  }
  return { state, notices };
}
