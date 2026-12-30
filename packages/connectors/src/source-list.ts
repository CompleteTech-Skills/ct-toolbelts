export type ConnectorType =
  "skillsmp" | "skills.sh" | "skills-directory" | "lobehub" | "agentskill.sh";

export type SourceEntry = {
  id: string;
  name: string;
  connector: ConnectorType;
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
export type SourceState = { list: SourceList; waiting: SourceEntry[] };
export type SourceNotice = {
  kind: "new-source" | "address-changed" | "removed" | "update-failed";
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

function validateSource(value: unknown): SourceEntry {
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
  const host = url.hostname.toLowerCase();
  const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
  const ipv6 = host.includes(":");
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.origin !== source.baseUrl ||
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
  if (new TextEncoder().encode(text).byteLength > 64 * 1024) {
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

export function applySourceUpdate(
  state: SourceState,
  update: SourceList,
): { state: SourceState; notices: SourceNotice[] } {
  if (update.revision <= state.list.revision) {
    return { state: structuredClone(state), notices: [] };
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
      sources.push({ ...old, enabled: next.enabled });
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
    state: {
      list: { format: 1, revision: update.revision, sources },
      waiting,
    },
    notices,
  };
}

export function acceptSource(state: SourceState, id: string): SourceState {
  const accepted = state.waiting.find((source) => source.id === id);
  if (!accepted) return structuredClone(state);
  return {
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
  };
}

function parseSavedState(text: string): SourceState {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid saved state");
  const saved = value as Record<string, unknown>;
  if (
    !hasOnlyKeys(saved, ["list", "waiting"]) ||
    !Array.isArray(saved.waiting)
  ) {
    const list = parseSourceList(text);
    return { list, waiting: [] };
  }
  const list = parseSourceList(JSON.stringify(saved.list));
  const waitingList = parseSourceList(
    JSON.stringify({
      format: 1,
      revision: list.revision,
      sources: saved.waiting,
    }),
  );
  return { list, waiting: waitingList.sources };
}

function equalState(left: SourceState, right: SourceState): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function loadSources(options: {
  readSaved(): Promise<string | undefined>;
  save(text: string): Promise<void>;
  fetchText?: (url: string) => Promise<string>;
}): Promise<{ state: SourceState; notices: SourceNotice[] }> {
  const builtIn = parseSourceList(JSON.stringify(BUILT_IN_SOURCES));
  let state: SourceState;
  let damagedSavedState = false;
  try {
    const saved = await options.readSaved();
    state =
      saved === undefined
        ? { list: structuredClone(builtIn), waiting: [] }
        : parseSavedState(saved);
  } catch {
    damagedSavedState = true;
    state = { list: structuredClone(builtIn), waiting: [] };
  }
  const beforeUpdates = structuredClone(state);
  const notices: SourceNotice[] = [];
  const builtInResult = applySourceUpdate(state, builtIn);
  state = builtInResult.state;
  notices.push(...builtInResult.notices);
  if (options.fetchText) {
    try {
      const fetched = parseSourceList(await options.fetchText(SOURCE_LIST_URL));
      const result = applySourceUpdate(state, fetched);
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
  if (damagedSavedState || !equalState(beforeUpdates, state)) {
    try {
      await options.save(JSON.stringify(state));
    } catch {
      // The in-memory state remains usable when persistence is unavailable.
    }
  }
  return { state, notices };
}
