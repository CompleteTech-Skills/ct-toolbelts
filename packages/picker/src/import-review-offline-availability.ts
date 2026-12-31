/** Read-only offline cache availability view layered onto an import preview. */

import type { OfflineFolderPinResult } from "../../core/src/folder-pin-offline-inventory.ts";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import {
  importPreviewBinding,
  importReviewView,
  readImportReviewAction,
  type ImportPreviewResult,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const CACHE_HIT_DISCLAIMER =
  "Cache status is informational only. A local cache hit does not prove permission, approval, trust, or readiness. No items were downloaded, saved, approved, or loaded.";

export type ImportOfflineSkillStatus =
  "available" | "missing" | "error" | "not-checked";

export type ImportOfflineInventoryEntry = {
  readonly identity: SkillFolderIdentity;
  readonly result: OfflineFolderPinResult;
};

export type ImportOfflineInventorySnapshot = {
  /** Preview binding token this inventory was requested for. */
  readonly previewId: string;
  /** Optional error when the inventory operation itself failed. */
  readonly error?: unknown;
  /** Per-pin offline inventory results. */
  readonly entries?: readonly ImportOfflineInventoryEntry[];
};

export type ImportOfflineSkillRow = {
  readonly kind: "skill";
  readonly rowPosition: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly status: ImportOfflineSkillStatus;
  readonly statusLabel: string;
  readonly fileCount: number | null;
  readonly errorMessage: string | null;
};

export type ImportOfflineToolRow = {
  readonly kind: "tool";
  readonly rowPosition: number;
  readonly server: string;
  readonly tool: string;
  readonly address: string | null;
  readonly addressLabel: string;
  readonly fingerprint: string;
  readonly status: "not-applicable";
  readonly statusLabel: string;
};

export type ImportOfflineAvailabilityRow =
  ImportOfflineSkillRow | ImportOfflineToolRow;

export type ImportOfflineAvailabilityCounts = {
  readonly totalRows: number;
  readonly skillRows: number;
  readonly toolRows: number;
  readonly available: number;
  readonly missing: number;
  readonly error: number;
  readonly notChecked: number;
};

export type ImportOfflineInventoryState =
  "none" | "applied" | "error" | "stale-preview";

export type ImportOfflineAvailabilityReport = {
  readonly previewId: string;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly inventoryState: ImportOfflineInventoryState;
  readonly inventoryError: string | null;
  readonly counts: ImportOfflineAvailabilityCounts;
  readonly rows: readonly ImportOfflineAvailabilityRow[];
};

export type ImportReviewOfflineAvailabilityOptions =
  ImportReviewScreenOptions & {
    /** Optional offline folder inventory bound to a previewId. */
    inventory?: ImportOfflineInventorySnapshot | null;
  };

export type ImportOfflineInventoryReader = (
  pins: readonly SkillFolderIdentity[],
) => Promise<readonly OfflineFolderPinResult[]>;

export type ImportOfflineAvailabilitySessionState = {
  readonly previewId: string | null;
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly inventory: ImportOfflineInventorySnapshot | null;
  readonly errorMessage: string | null;
};

export type ImportOfflineAvailabilityOutcome = {
  readonly applied: boolean;
  readonly state: ImportOfflineAvailabilitySessionState;
};

export type ImportOfflineAvailabilitySession = {
  getState: () => ImportOfflineAvailabilitySessionState;
  setPreview: (
    result: ImportResult,
    options?: ImportReviewScreenOptions,
  ) => ImportOfflineAvailabilitySessionState;
  start: (
    result: ImportResult,
    readInventory: ImportOfflineInventoryReader,
    options?: ImportReviewScreenOptions,
  ) => Promise<ImportOfflineAvailabilityOutcome>;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return cleanText(error.message.trim());
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return cleanText(error.trim());
  }
  return "Could not read local cache inventory.";
}

function resolvePreviewId(
  preview: ImportPreviewResult,
  options?: ImportReviewScreenOptions,
): string {
  if (options?.previewId !== undefined && options.previewId.trim().length > 0) {
    return options.previewId;
  }
  return importPreviewBinding(preview);
}

function canonicalRepository(repository: string): string | null {
  const match =
    typeof repository === "string" &&
    /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i.exec(repository);
  if (!match || /\/\.{1,2}$/.test(repository)) {
    return null;
  }
  return match[1]!.toLowerCase();
}

function normalizeFolder(folder: string): string | null {
  if (
    typeof folder !== "string" ||
    folder.length === 0 ||
    (folder !== "." && folder.startsWith("/")) ||
    folder.includes("\\") ||
    folder.includes("\0")
  ) {
    return null;
  }
  if (folder !== ".") {
    const segments = folder.split("/");
    if (
      segments.some(
        (segment) =>
          segment.length === 0 || segment === "." || segment === "..",
      )
    ) {
      return null;
    }
  }
  return folder;
}

function normalizeFullCommit(commit: string): string | null {
  if (
    typeof commit !== "string" ||
    !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(commit)
  ) {
    return null;
  }
  return commit.toLowerCase();
}

function normalizeIdentity(
  identity: SkillFolderIdentity,
): SkillFolderIdentity | null {
  const repository = canonicalRepository(identity.repository);
  const folder = normalizeFolder(identity.folder);
  const commit = normalizeFullCommit(identity.commit);
  if (repository === null || folder === null || commit === null) {
    return null;
  }
  return { repository, folder, commit };
}

function identityKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

/** Extract unique canonical skill pins (repository, folder, full commit) from preview rows. */
export function extractSkillInventoryPins(
  rows: readonly ImportRow[],
): readonly SkillFolderIdentity[] {
  const seen = new Set<string>();
  const pins: SkillFolderIdentity[] = [];

  for (const row of rows) {
    if (row.kind !== "skill") continue;
    const normalized = normalizeIdentity({
      repository: row.repo,
      folder: row.path,
      commit: row.commit,
    });
    if (normalized === null) continue;
    const key = identityKey(normalized);
    if (seen.has(key)) continue;
    seen.add(key);
    pins.push(Object.freeze(normalized));
  }

  return Object.freeze(pins);
}

/** Pair offline inventory results with the exact pin list requested for them. */
export function pairOfflineInventoryResults(
  pins: readonly SkillFolderIdentity[],
  results: readonly OfflineFolderPinResult[],
): readonly ImportOfflineInventoryEntry[] {
  const limit = Math.min(pins.length, results.length);
  const entries: ImportOfflineInventoryEntry[] = [];
  for (let i = 0; i < limit; i += 1) {
    const pin = pins[i]!;
    entries.push(
      Object.freeze({
        identity: Object.freeze({
          repository: pin.repository,
          folder: pin.folder,
          commit: pin.commit,
        }),
        result: results[i]!,
      }),
    );
  }
  return Object.freeze(entries);
}

function indexInventoryEntries(
  entries: readonly ImportOfflineInventoryEntry[],
): Map<string, OfflineFolderPinResult> {
  const index = new Map<string, OfflineFolderPinResult>();

  for (const entry of entries) {
    const requested = normalizeIdentity(entry.identity);
    if (requested === null) continue;
    const key = identityKey(requested);

    if (entry.result.status === "available") {
      const returned = normalizeIdentity(entry.result.folder.identity);
      if (returned === null || identityKey(returned) !== key) {
        index.set(key, {
          status: "error",
          error: new Error(
            "Cached folder identity does not match the requested skill revision.",
          ),
        });
        continue;
      }
    }

    index.set(key, entry.result);
  }

  return index;
}

function statusLabelForSkill(status: ImportOfflineSkillStatus): string {
  switch (status) {
    case "available":
      return "Cached locally (exact revision)";
    case "missing":
      return "Not cached locally";
    case "error":
      return "Inventory error";
    case "not-checked":
      return "Offline cache not checked";
  }
}

/** Match an already parsed preview against an optional offline inventory snapshot. */
export function matchImportPreviewOfflineAvailability(
  preview: ImportPreviewResult,
  options?: ImportReviewOfflineAvailabilityOptions,
): ImportOfflineAvailabilityReport {
  const previewId = resolvePreviewId(preview, options);
  const inventory = options?.inventory ?? null;

  let inventoryState: ImportOfflineInventoryState = "none";
  let inventoryError: string | null = null;
  let indexed: Map<string, OfflineFolderPinResult> | null = null;

  if (inventory !== null) {
    if (inventory.previewId !== previewId) {
      inventoryState = "stale-preview";
    } else if (inventory.error !== undefined) {
      inventoryState = "error";
      inventoryError = formatErrorMessage(inventory.error);
    } else {
      inventoryState = "applied";
      indexed = indexInventoryEntries(inventory.entries ?? []);
    }
  }

  let skillRows = 0;
  let toolRows = 0;
  let available = 0;
  let missing = 0;
  let error = 0;
  let notChecked = 0;

  const rows: ImportOfflineAvailabilityRow[] = preview.rows.map((row, idx) => {
    const rowPosition = idx + 1;
    if (row.kind === "tool") {
      toolRows += 1;
      return Object.freeze({
        kind: "tool" as const,
        rowPosition,
        server: cleanText(row.server),
        tool: cleanText(row.tool),
        address: row.address,
        addressLabel: formatAddress(row.address),
        fingerprint: cleanText(row.fingerprint),
        status: "not-applicable" as const,
        statusLabel: "Tool (not a cached skill folder)",
      });
    }

    skillRows += 1;
    let status: ImportOfflineSkillStatus = "not-checked";
    let fileCount: number | null = null;
    let errorMessage: string | null = null;

    if (inventoryState === "error") {
      status = "error";
      errorMessage = inventoryError;
    } else if (inventoryState === "applied" && indexed !== null) {
      const normalized = normalizeIdentity({
        repository: row.repo,
        folder: row.path,
        commit: row.commit,
      });
      if (normalized === null) {
        status = "error";
        errorMessage =
          "Skill revision identity is not valid for exact cache matching.";
      } else {
        const match = indexed.get(identityKey(normalized));
        if (match === undefined) {
          status = "not-checked";
        } else if (match.status === "available") {
          status = "available";
          fileCount = match.folder.files.length;
        } else if (match.status === "missing") {
          status = "missing";
        } else {
          status = "error";
          errorMessage = formatErrorMessage(match.error);
        }
      }
    }

    if (status === "available") available += 1;
    else if (status === "missing") missing += 1;
    else if (status === "error") error += 1;
    else notChecked += 1;

    return Object.freeze({
      kind: "skill" as const,
      rowPosition,
      name: cleanText(row.name),
      provider: cleanText(row.provider),
      repo: cleanText(row.repo),
      path: cleanText(row.path),
      commit: cleanText(row.commit),
      status,
      statusLabel: statusLabelForSkill(status),
      fileCount,
      errorMessage,
    });
  });

  return Object.freeze({
    previewId,
    beltName: cleanText(preview.belt.name),
    beltVersion: cleanText(preview.belt.version),
    inventoryState,
    inventoryError,
    counts: Object.freeze({
      totalRows: rows.length,
      skillRows,
      toolRows,
      available,
      missing,
      error,
      notChecked,
    }),
    rows: Object.freeze(rows),
  });
}

function renderAvailabilityRow(row: ImportOfflineAvailabilityRow): ViewNode {
  if (row.kind === "tool") {
    return el(
      "li",
      {},
      el("strong", {}, `Row ${row.rowPosition}: ${row.tool}`),
      ` — ${row.statusLabel}`,
      el(
        "dl",
        {},
        el("dt", {}, "Kind"),
        el("dd", {}, "tool"),
        el("dt", {}, "Server"),
        el("dd", {}, row.server),
        el("dt", {}, "Address"),
        el("dd", {}, row.addressLabel),
        el("dt", {}, "Fingerprint"),
        el("dd", {}, el("code", {}, row.fingerprint)),
      ),
    );
  }

  const details: ViewNode[] = [
    el("dt", {}, "Kind"),
    el("dd", {}, "skill"),
    el("dt", {}, "Provider"),
    el("dd", {}, row.provider),
    el("dt", {}, "Repository"),
    el("dd", {}, row.repo),
    el("dt", {}, "Folder"),
    el("dd", {}, row.path),
    el("dt", {}, "Commit"),
    el("dd", {}, el("code", {}, row.commit)),
    el("dt", {}, "Offline cache"),
    el("dd", {}, row.statusLabel),
  ];

  if (row.status === "available" && row.fileCount !== null) {
    details.push(
      el("dt", {}, "Cached files"),
      el("dd", {}, String(row.fileCount)),
    );
  }
  if (row.status === "error" && row.errorMessage !== null) {
    details.push(
      el("dt", {}, "Inventory error detail"),
      el("dd", { class: "error" }, row.errorMessage),
    );
  }

  return el(
    "li",
    {},
    el("strong", {}, `Row ${row.rowPosition}: ${row.name}`),
    ` — ${row.statusLabel}`,
    el("dl", {}, ...details),
  );
}

function buildOfflineAvailabilitySection(
  report: ImportOfflineAvailabilityReport,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Offline cache availability"),
    el("p", {}, CACHE_HIT_DISCLAIMER),
  ];

  if (report.inventoryState === "stale-preview") {
    children.push(
      el("p", {}, "Offline cache inventory is not available for this preview."),
    );
  } else if (
    report.inventoryState === "error" &&
    report.inventoryError !== null
  ) {
    children.push(
      el("p", { class: "error" }, `Inventory error: ${report.inventoryError}`),
    );
  } else if (report.inventoryState === "none") {
    children.push(
      el("p", {}, "No offline folder inventory was provided for this preview."),
    );
  }

  if (report.counts.skillRows > 0) {
    children.push(
      el(
        "p",
        {},
        `Cached locally: ${report.counts.available}; Missing snapshots: ${report.counts.missing}; Inventory errors: ${report.counts.error}; Not checked: ${report.counts.notChecked}.`,
      ),
    );
  }

  if (report.rows.length > 0) {
    children.push(el("ol", {}, ...report.rows.map(renderAvailabilityRow)));
  }

  return el(
    "section",
    { "aria-label": "Offline cache availability" },
    ...children,
  );
}

function insertBeforeForms(
  body: readonly ViewNode[],
  section: ViewElement,
): ViewNode[] {
  const next = [...body];
  const insertAt = next.findIndex(
    (node) => typeof node !== "string" && node.tag === "form",
  );
  if (insertAt === -1) {
    next.push(section);
  } else {
    next.splice(insertAt, 0, section);
  }
  return next;
}

/** Compose the full import review view with an optional read-only offline availability section. */
export function importReviewOfflineAvailabilityView(
  result: ImportResult,
  options?: ImportReviewOfflineAvailabilityOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") {
    return base;
  }

  const report = matchImportPreviewOfflineAvailability(result, options);
  const section = buildOfflineAvailabilitySection(report);

  return {
    title: base.title,
    body: insertBeforeForms(base.body, section),
    announcement: base.announcement,
  };
}

/** Delegate continue/cancel actions directly to readImportReviewAction while preserving the offline view. */
export function readImportReviewOfflineAvailabilityAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewOfflineAvailabilityOptions,
): ImportReviewActionResult {
  const outcome = readImportReviewAction(values, result, options);
  if (outcome.status === "continue" || result.status !== "preview") {
    return outcome;
  }

  return {
    ...outcome,
    view: importReviewOfflineAvailabilityView(result, {
      ...options,
      notice: outcome.message,
    }),
  };
}

/** Track offline inventory requests across replaced previews and out-of-order completions. */
export function createImportOfflineAvailabilitySession(): ImportOfflineAvailabilitySession {
  let latestRequestId = 0;
  let state: ImportOfflineAvailabilitySessionState = Object.freeze({
    previewId: null,
    status: "idle",
    inventory: null,
    errorMessage: null,
  });

  function snapshot(): ImportOfflineAvailabilitySessionState {
    return state;
  }

  function setPreview(
    result: ImportResult,
    options?: ImportReviewScreenOptions,
  ): ImportOfflineAvailabilitySessionState {
    latestRequestId += 1;
    if (result.status !== "preview") {
      state = Object.freeze({
        previewId: null,
        status: "idle",
        inventory: null,
        errorMessage: null,
      });
      return state;
    }
    const previewId = resolvePreviewId(result, options);
    state = Object.freeze({
      previewId,
      status: "idle",
      inventory: null,
      errorMessage: null,
    });
    return state;
  }

  async function start(
    result: ImportResult,
    readInventory: ImportOfflineInventoryReader,
    options?: ImportReviewScreenOptions,
  ): Promise<ImportOfflineAvailabilityOutcome> {
    const requestId = ++latestRequestId;

    if (result.status !== "preview") {
      state = Object.freeze({
        previewId: null,
        status: "idle",
        inventory: null,
        errorMessage: null,
      });
      return { applied: true, state };
    }

    const previewId = resolvePreviewId(result, options);
    const pins = extractSkillInventoryPins(result.rows);

    if (pins.length === 0) {
      state = Object.freeze({
        previewId,
        status: "ready",
        inventory: Object.freeze({
          previewId,
          entries: Object.freeze([]),
        }),
        errorMessage: null,
      });
      return { applied: true, state };
    }

    state = Object.freeze({
      previewId,
      status: "loading",
      inventory: null,
      errorMessage: null,
    });

    try {
      const results = await readInventory(pins);
      if (requestId !== latestRequestId || state.previewId !== previewId) {
        return { applied: false, state };
      }
      const entries = pairOfflineInventoryResults(pins, results);
      state = Object.freeze({
        previewId,
        status: "ready",
        inventory: Object.freeze({ previewId, entries }),
        errorMessage: null,
      });
      return { applied: true, state };
    } catch (error) {
      if (requestId !== latestRequestId || state.previewId !== previewId) {
        return { applied: false, state };
      }
      const errorMessage = formatErrorMessage(error);
      state = Object.freeze({
        previewId,
        status: "error",
        inventory: Object.freeze({ previewId, error }),
        errorMessage,
      });
      return { applied: true, state };
    }
  }

  return {
    getState: snapshot,
    setPreview,
    start,
  };
}

export { importPreviewBinding };
