import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
} from "./index-entry.ts";
import {
  openLocalIndex,
  type IndexFile,
  type LocalIndex,
} from "./local-index.ts";

export type LedgerScopeInput = {
  scope: string;
  entries: readonly IndexEntry[];
  /** Whether saveable entries in this scope are expected to survive refresh. Defaults to true. */
  expectedSaved?: boolean;
};

export type BuildIndexRefreshStorageLedgerOptions = {
  running: Pick<LocalIndex, "all">;
  file: Pick<IndexFile, "read">;
  scopes?: readonly LedgerScopeInput[];
};

export type MarkedField =
  "kind" | "tasks" | "category" | "useCases" | "provider" | "sources";

export type OriginDifference = {
  running?: FieldOrigin;
  recovered?: FieldOrigin;
};

export type LedgerEntryStatus =
  | "matched"
  | "changed-in-recovery"
  | "session-only"
  | "saved-under-other-scope"
  | "unexpected-loss"
  | "recovered-only";

export type UnexpectedLossReason =
  "running-saveable-missing" | "expected-scope-missing";

export type PublicLedgerEntry = {
  id: string;
  status: LedgerEntryStatus;
  runningVersion?: string;
  recoveredVersion?: string;
  runningMayBeSaved?: boolean;
  recoveredMayBeSaved?: boolean;
  originDifferences: Partial<Record<MarkedField, OriginDifference>>;
  expectedScopes: string[];
  sessionOnlyScopes: string[];
  recoveredScopes: string[];
  savedUnderOtherScope: boolean;
  unexpectedLossReason?: UnexpectedLossReason;
};

export type LedgerStatusCounts = {
  total: number;
  matched: number;
  changedInRecovery: number;
  sessionOnly: number;
  savedUnderOtherScope: number;
  unexpectedLoss: number;
  recoveredOnly: number;
};

export type IndexRefreshStorageLedger = {
  basis: "captured-local-index-and-isolated-file";
  readOnly: true;
  storageReadable: boolean;
  storageReadError?: string;
  publicCounts: LedgerStatusCounts;
  privateCounts: LedgerStatusCounts;
  entries: PublicLedgerEntry[];
  unexpectedLosses: string[];
};

type ScopedRecord = { scope: string; entry: IndexEntry };
type SuppliedRecord = {
  scope: string;
  entry: IndexEntry;
  expectedSaved: boolean;
};

const MARKED_FIELDS: readonly MarkedField[] = [
  "kind",
  "tasks",
  "category",
  "useCases",
  "provider",
  "sources",
];

function emptyCounts(): LedgerStatusCounts {
  return {
    total: 0,
    matched: 0,
    changedInRecovery: 0,
    sessionOnly: 0,
    savedUnderOtherScope: 0,
    unexpectedLoss: 0,
    recoveredOnly: 0,
  };
}

function recordCount(
  counts: LedgerStatusCounts,
  status: LedgerEntryStatus,
): void {
  counts.total += 1;
  switch (status) {
    case "matched":
      counts.matched += 1;
      break;
    case "changed-in-recovery":
      counts.changedInRecovery += 1;
      break;
    case "session-only":
      counts.sessionOnly += 1;
      break;
    case "saved-under-other-scope":
      counts.savedUnderOtherScope += 1;
      break;
    case "unexpected-loss":
      counts.unexpectedLoss += 1;
      break;
    case "recovered-only":
      counts.recoveredOnly += 1;
      break;
  }
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function readStoredRecords(text: string | undefined): ScopedRecord[] {
  if (text === undefined) return [];
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }
  const records = (parsed as { records?: unknown }).records;
  if (!Array.isArray(records)) return [];
  const result: ScopedRecord[] = [];
  for (const record of records) {
    try {
      if (
        record === null ||
        typeof record !== "object" ||
        Array.isArray(record)
      ) {
        continue;
      }
      const candidate = record as { scope?: unknown; entry?: unknown };
      if (typeof candidate.scope !== "string" || candidate.scope.length === 0) {
        continue;
      }
      const entry = checkIndexEntry(candidate.entry);
      if (!entry.mayBeSaved) continue;
      result.push({ scope: candidate.scope, entry });
    } catch {
      // Match openLocalIndex: skip damaged records while keeping valid ones.
    }
  }
  return result;
}

function compareOrigins(
  running: IndexEntry,
  recovered: IndexEntry,
): Partial<Record<MarkedField, OriginDifference>> {
  const differences: Partial<Record<MarkedField, OriginDifference>> = {};
  for (const field of MARKED_FIELDS) {
    const runningOrigin = running[field]?.origin;
    const recoveredOrigin = recovered[field]?.origin;
    if (runningOrigin !== recoveredOrigin) {
      differences[field] = {
        ...(runningOrigin !== undefined ? { running: runningOrigin } : {}),
        ...(recoveredOrigin !== undefined
          ? { recovered: recoveredOrigin }
          : {}),
      };
    }
  }
  return differences;
}

function validateScopeInputs(
  scopes: readonly LedgerScopeInput[] | undefined,
): SuppliedRecord[] {
  if (scopes === undefined) return [];
  if (!Array.isArray(scopes)) {
    throw new TypeError("scopes must be an array");
  }
  const result: SuppliedRecord[] = [];
  for (const item of scopes) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError("scope input must be an object");
    }
    if (typeof item.scope !== "string" || item.scope.trim().length === 0) {
      throw new TypeError("scope must be a non-empty string");
    }
    if (!Array.isArray(item.entries)) {
      throw new TypeError("scope entries must be an array");
    }
    const expectedSaved = item.expectedSaved ?? true;
    if (typeof expectedSaved !== "boolean") {
      throw new TypeError("expectedSaved must be a boolean");
    }
    for (const rawEntry of item.entries) {
      result.push({
        scope: item.scope,
        entry: checkIndexEntry(rawEntry),
        expectedSaved,
      });
    }
  }
  return result;
}

/**
 * Build a read-only comparison between a running local index and a fresh reader
 * opened against an isolated snapshot of the underlying IndexFile.
 *
 * Private entries are counted separately without revealing any of their fields,
 * identifiers, or scope names.
 */
export async function buildIndexRefreshStorageLedger(
  options: BuildIndexRefreshStorageLedgerOptions,
): Promise<IndexRefreshStorageLedger> {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("options must be an object");
  }
  if (
    options.running === null ||
    typeof options.running !== "object" ||
    typeof options.running.all !== "function"
  ) {
    throw new TypeError("running must provide an all() method");
  }
  if (
    options.file === null ||
    typeof options.file !== "object" ||
    typeof options.file.read !== "function"
  ) {
    throw new TypeError("file must provide a read() method");
  }

  const supplied = validateScopeInputs(options.scopes);
  const runningEntries = options.running
    .all()
    .map((entry) => checkIndexEntry(entry));
  const runningById = new Map<string, IndexEntry>();
  for (const entry of runningEntries) {
    runningById.set(entry.id, entry);
  }

  let capturedText: string | undefined;
  let storageReadable = true;
  let storageReadError: string | undefined;
  try {
    capturedText = await options.file.read();
  } catch (error) {
    storageReadable = false;
    storageReadError = error instanceof Error ? error.message : String(error);
  }

  const isolatedFile: IndexFile = {
    read: async () => capturedText,
    replace: async () => {
      throw new Error("Index refresh storage ledger is read-only");
    },
  };
  const recoveredIndex = await openLocalIndex(isolatedFile);
  const recoveredById = new Map<string, IndexEntry>();
  for (const entry of recoveredIndex.all()) {
    recoveredById.set(entry.id, entry);
  }

  let storedRecords: ScopedRecord[] = [];
  if (storageReadable && capturedText !== undefined) {
    try {
      storedRecords = readStoredRecords(capturedText);
    } catch {
      storageReadable = false;
      storageReadError = "Storage content could not be parsed";
    }
  }

  const storedById = new Map<string, ScopedRecord[]>();
  for (const record of storedRecords) {
    const list = storedById.get(record.entry.id) ?? [];
    list.push(record);
    storedById.set(record.entry.id, list);
  }

  const suppliedById = new Map<string, SuppliedRecord[]>();
  for (const record of supplied) {
    const list = suppliedById.get(record.entry.id) ?? [];
    list.push(record);
    suppliedById.set(record.entry.id, list);
  }

  const privateScopes = new Set([
    ...supplied
      .filter((record) => record.entry.private)
      .map((record) => record.scope),
    ...storedRecords
      .filter((record) => record.entry.private)
      .map((record) => record.scope),
  ]);

  const publicScopes = (scopes: readonly string[]): string[] =>
    scopes.filter((scope) => !privateScopes.has(scope));

  const allIds = uniqueSorted([
    ...runningById.keys(),
    ...recoveredById.keys(),
    ...suppliedById.keys(),
  ]);

  const publicCounts = emptyCounts();
  const privateCounts = emptyCounts();
  const entries: PublicLedgerEntry[] = [];
  const unexpectedLosses: string[] = [];

  for (const id of allIds) {
    const runningEntry = runningById.get(id);
    const recoveredEntry = recoveredById.get(id);
    const suppliedForId = suppliedById.get(id) ?? [];
    const storedForId = storedById.get(id) ?? [];

    const isPrivate =
      runningEntry?.private === true ||
      recoveredEntry?.private === true ||
      suppliedForId.some((item) => item.entry.private) ||
      storedForId.some((item) => item.entry.private);

    const expectedScopes = uniqueSorted(
      suppliedForId
        .filter((item) => item.expectedSaved && item.entry.mayBeSaved)
        .map((item) => item.scope),
    );
    const sessionOnlyScopes = uniqueSorted(
      suppliedForId
        .filter((item) => !item.entry.mayBeSaved || !item.expectedSaved)
        .map((item) => item.scope),
    );
    const recoveredScopes = uniqueSorted(storedForId.map((item) => item.scope));

    let status: LedgerEntryStatus;
    let originDifferences: Partial<Record<MarkedField, OriginDifference>> = {};
    let savedUnderOtherScope = false;
    let unexpectedLossReason: UnexpectedLossReason | undefined;

    if (runningEntry === undefined && recoveredEntry === undefined) {
      if (expectedScopes.length > 0) {
        status = "unexpected-loss";
        unexpectedLossReason = "expected-scope-missing";
      } else {
        status = "session-only";
      }
    } else if (runningEntry !== undefined && recoveredEntry === undefined) {
      if (runningEntry.mayBeSaved) {
        if (suppliedForId.length > 0 && expectedScopes.length === 0) {
          status = "session-only";
        } else {
          status = "unexpected-loss";
          unexpectedLossReason = "running-saveable-missing";
        }
      } else if (expectedScopes.length > 0) {
        status = "unexpected-loss";
        unexpectedLossReason = "expected-scope-missing";
      } else {
        status = "session-only";
      }
    } else if (runningEntry === undefined && recoveredEntry !== undefined) {
      status = "recovered-only";
    } else {
      const runningVal = runningEntry!;
      const recoveredVal = recoveredEntry!;
      originDifferences = compareOrigins(runningVal, recoveredVal);
      const versionChanged = runningVal.version !== recoveredVal.version;
      const hasOtherSavedScope =
        recoveredScopes.some((scope) => !sessionOnlyScopes.includes(scope)) &&
        (sessionOnlyScopes.length > 0 || !runningVal.mayBeSaved);

      if (hasOtherSavedScope) {
        status = "saved-under-other-scope";
        savedUnderOtherScope = true;
      } else if (versionChanged || Object.keys(originDifferences).length > 0) {
        status = "changed-in-recovery";
      } else {
        status = "matched";
      }
    }

    if (isPrivate) {
      recordCount(privateCounts, status);
      continue;
    }

    recordCount(publicCounts, status);
    if (status === "unexpected-loss") {
      unexpectedLosses.push(id);
    }

    entries.push({
      id,
      status,
      ...(runningEntry?.version !== undefined
        ? { runningVersion: runningEntry.version }
        : {}),
      ...(recoveredEntry?.version !== undefined
        ? { recoveredVersion: recoveredEntry.version }
        : {}),
      ...(runningEntry !== undefined
        ? { runningMayBeSaved: runningEntry.mayBeSaved }
        : {}),
      ...(recoveredEntry !== undefined
        ? { recoveredMayBeSaved: recoveredEntry.mayBeSaved }
        : {}),
      originDifferences,
      expectedScopes: publicScopes(expectedScopes),
      sessionOnlyScopes: publicScopes(sessionOnlyScopes),
      recoveredScopes: publicScopes(recoveredScopes),
      savedUnderOtherScope,
      ...(unexpectedLossReason !== undefined ? { unexpectedLossReason } : {}),
    });
  }

  return {
    basis: "captured-local-index-and-isolated-file",
    readOnly: true,
    storageReadable,
    ...(storageReadError !== undefined ? { storageReadError } : {}),
    publicCounts,
    privateCounts,
    entries,
    unexpectedLosses,
  };
}
