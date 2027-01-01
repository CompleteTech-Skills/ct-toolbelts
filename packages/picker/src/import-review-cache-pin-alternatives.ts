/**
 * Read-only companion to import-review-offline-availability that explains the
 * difference between a missing imported revision and having no local copy of
 * a skill folder at all. Identifies other cached commits of the exact same
 * repository and folder as informational alternatives only.
 *
 * Never substitutes versions, fetches files, saves, approves, or loads.
 */

import type { OfflineFolderPinResult } from "../../core/src/folder-pin-offline-inventory.ts";
import type { ImportResult } from "../../core/src/import-preview.ts";
import type { SkillFolderIdentity } from "../../core/src/skill-folder-cache.ts";
import {
  CACHE_HIT_DISCLAIMER,
  importPreviewBinding,
  importReviewOfflineAvailabilityView,
  readImportReviewOfflineAvailabilityAction,
  type ImportOfflineInventoryEntry,
  type ImportOfflineInventorySnapshot,
  type ImportReviewOfflineAvailabilityOptions,
} from "./import-review-offline-availability.ts";
import type {
  ImportPreviewResult,
  ImportReviewActionResult,
  ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const CACHE_PIN_ALTERNATIVES_DISCLAIMER =
  "A missing imported revision means another commit of this exact repository and folder is cached locally, whereas having no local copy means no revision of this skill folder is cached at all. Other cached commits are informational alternatives only and are never substituted for the requested commit. No files were fetched, downloaded, saved, approved, or loaded.";

export type CachePinAlternativeStatus =
  | "exact-match"
  | "other-revisions-cached"
  | "no-local-copy"
  | "incomplete-inventory"
  | "inventory-error"
  | "stale-preview"
  | "not-checked";

export type CachedCommitAlternative = {
  readonly repository: string;
  readonly folder: string;
  readonly commit: string;
  readonly fileCount: number;
};

export type ImportCachePinAlternativeSkillRow = {
  readonly kind: "skill";
  readonly rowPosition: number;
  readonly name: string;
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly requestedCommit: string;
  readonly status: CachePinAlternativeStatus;
  readonly statusLabel: string;
  readonly explanation: string;
  readonly exactFileCount: number | null;
  readonly alternatives: readonly CachedCommitAlternative[];
  readonly errorMessage: string | null;
};

export type ImportCachePinAlternativeToolRow = {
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

export type ImportCachePinAlternativeRow =
  ImportCachePinAlternativeSkillRow | ImportCachePinAlternativeToolRow;

export type ImportCachePinAlternativesCounts = {
  readonly totalRows: number;
  readonly skillRows: number;
  readonly toolRows: number;
  readonly exactMatch: number;
  readonly otherRevisionsCached: number;
  readonly noLocalCopy: number;
  readonly incompleteInventory: number;
  readonly inventoryError: number;
  readonly stalePreview: number;
  readonly notChecked: number;
};

export type ImportCachePinAlternativesInventoryState =
  "none" | "applied" | "incomplete" | "error" | "stale-preview";

export type ImportCachePinAlternativesInventory =
  ImportOfflineInventorySnapshot & {
    /** Must be true to claim exhaustive coverage of cached folder revisions. */
    readonly complete?: boolean;
  };

export type ImportReviewCachePinAlternativesOptions =
  ImportReviewScreenOptions & {
    /** Optional supplied inventory of exact folder pins bound to previewId. */
    inventory?: ImportCachePinAlternativesInventory | null;
  };

export type ImportCachePinAlternativesReport = {
  readonly readOnly: true;
  readonly informationalOnly: true;
  readonly neverSubstitutes: true;
  readonly previewId: string;
  readonly beltName: string;
  readonly beltVersion: string;
  readonly inventoryState: ImportCachePinAlternativesInventoryState;
  readonly inventoryError: string | null;
  readonly counts: ImportCachePinAlternativesCounts;
  readonly rows: readonly ImportCachePinAlternativeRow[];
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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
  if (identity === null || typeof identity !== "object") {
    return null;
  }
  const repository = canonicalRepository(identity.repository);
  const folder = normalizeFolder(identity.folder);
  const commit = normalizeFullCommit(identity.commit);
  if (repository === null || folder === null || commit === null) {
    return null;
  }
  return { repository, folder, commit };
}

function pinKey(identity: SkillFolderIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function folderKey(repository: string, folder: string): string {
  return JSON.stringify([repository, folder]);
}

function formatAddress(address: string | null): string {
  if (address === null || address.trim().length === 0) {
    return "Address not provided";
  }
  return cleanText(address);
}

type IndexedFolderState = {
  /** Confirmed available commits keyed by full lowercase commit hash. */
  readonly available: Map<string, CachedCommitAlternative>;
  /** Exact error messages for commits whose inventory entry failed. */
  readonly errors: Map<string, string>;
};

type IndexedInventory = {
  /** Exact requested pin results keyed by normalized (repository, folder, commit). */
  readonly exact: Map<string, OfflineFolderPinResult>;
  /** Per-folder aggregate of verified cached commits and errors. */
  readonly byFolder: Map<string, IndexedFolderState>;
  /** True if any supplied entry was malformed or unreadable. */
  readonly hadMalformedEntry: boolean;
};

function getOrCreateFolderState(
  byFolder: Map<string, IndexedFolderState>,
  repository: string,
  folder: string,
): IndexedFolderState {
  const key = folderKey(repository, folder);
  let existing = byFolder.get(key);
  if (!existing) {
    existing = {
      available: new Map<string, CachedCommitAlternative>(),
      errors: new Map<string, string>(),
    };
    byFolder.set(key, existing);
  }
  return existing;
}

function indexInventoryEntries(
  entries: readonly ImportOfflineInventoryEntry[],
): IndexedInventory {
  const exact = new Map<string, OfflineFolderPinResult>();
  const byFolder = new Map<string, IndexedFolderState>();
  let hadMalformedEntry = false;

  for (const entry of entries) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      entry.result === null ||
      typeof entry.result !== "object"
    ) {
      hadMalformedEntry = true;
      continue;
    }

    const requested = normalizeIdentity(entry.identity);
    if (requested === null) {
      hadMalformedEntry = true;
      continue;
    }

    const key = pinKey(requested);
    const folderState = getOrCreateFolderState(
      byFolder,
      requested.repository,
      requested.folder,
    );

    if (entry.result.status === "available") {
      const folderObj = entry.result.folder;
      const returned =
        folderObj !== null && typeof folderObj === "object"
          ? normalizeIdentity(folderObj.identity)
          : null;
      if (
        returned === null ||
        pinKey(returned) !== key ||
        !Array.isArray(folderObj.files)
      ) {
        hadMalformedEntry = true;
        const mismatchError = new Error(
          "Cached folder identity does not match the requested skill revision.",
        );
        exact.set(key, { status: "error", error: mismatchError });
        folderState.errors.set(
          requested.commit,
          formatErrorMessage(mismatchError),
        );
        folderState.available.delete(requested.commit);
        continue;
      }

      const previous = exact.get(key);
      if (previous?.status === "error") {
        // Never overwrite an error for the same pin with an available entry.
        continue;
      }

      exact.set(key, entry.result);
      if (!folderState.errors.has(requested.commit)) {
        folderState.available.set(
          requested.commit,
          Object.freeze({
            repository: requested.repository,
            folder: requested.folder,
            commit: requested.commit,
            fileCount: folderObj.files.length,
          }),
        );
      }
      continue;
    }

    if (entry.result.status === "missing") {
      const previous = exact.get(key);
      if (previous === undefined || previous.status === "missing") {
        exact.set(key, entry.result);
      }
      continue;
    }

    if (entry.result.status === "error") {
      const message = formatErrorMessage(entry.result.error);
      exact.set(key, entry.result);
      folderState.errors.set(requested.commit, message);
      folderState.available.delete(requested.commit);
      continue;
    }

    hadMalformedEntry = true;
  }

  return { exact, byFolder, hadMalformedEntry };
}

function collectAlternatives(
  folderState: IndexedFolderState | undefined,
  requestedCommit: string,
): readonly CachedCommitAlternative[] {
  if (!folderState) return Object.freeze([]);
  const alternatives: CachedCommitAlternative[] = [];
  for (const [commit, alt] of folderState.available.entries()) {
    if (commit === requestedCommit) continue;
    alternatives.push(alt);
  }
  alternatives.sort((left, right) =>
    compareCodeUnits(left.commit, right.commit),
  );
  return Object.freeze(alternatives);
}

function hasOtherFolderErrors(
  folderState: IndexedFolderState | undefined,
  requestedCommit: string,
): boolean {
  if (!folderState) return false;
  for (const commit of folderState.errors.keys()) {
    if (commit !== requestedCommit) return true;
  }
  return false;
}

function statusLabel(status: CachePinAlternativeStatus): string {
  switch (status) {
    case "exact-match":
      return "Cached locally (exact requested commit)";
    case "other-revisions-cached":
      return "Requested revision missing; other cached commits exist (informational only)";
    case "no-local-copy":
      return "No local copy of this skill folder (confirmed miss)";
    case "incomplete-inventory":
      return "Inventory incomplete; absence cannot be confirmed";
    case "inventory-error":
      return "Inventory error; local cache status could not be confirmed";
    case "stale-preview":
      return "Inventory does not match this preview";
    case "not-checked":
      return "Offline cache not checked";
  }
}

/**
 * Analyze an import preview against a supplied exact folder pin inventory.
 * Distinguishes an exact match, a missing imported revision with other cached
 * commits of the exact same repository and folder, a confirmed miss (no local
 * copy at all), an incomplete inventory, and an inventory error.
 */
export function analyzeImportCachePinAlternatives(
  preview: ImportPreviewResult,
  options?: ImportReviewCachePinAlternativesOptions,
): ImportCachePinAlternativesReport {
  const previewId = resolvePreviewId(preview, options);
  const inventory = options?.inventory ?? null;

  let inventoryState: ImportCachePinAlternativesInventoryState = "none";
  let inventoryError: string | null = null;
  let indexed: IndexedInventory | null = null;

  if (inventory !== null) {
    if (inventory.previewId !== previewId) {
      inventoryState = "stale-preview";
    } else if ("error" in inventory) {
      inventoryState = "error";
      inventoryError = formatErrorMessage(inventory.error);
    } else if (!Array.isArray(inventory.entries)) {
      inventoryState = "incomplete";
      inventoryError = "Supplied inventory entries are missing or unreadable.";
    } else {
      indexed = indexInventoryEntries(inventory.entries);
      inventoryState =
        inventory.complete !== true || indexed.hadMalformedEntry
          ? "incomplete"
          : "applied";
      if (indexed.hadMalformedEntry) {
        inventoryError =
          "One or more inventory entries were malformed or unreadable.";
      }
    }
  }

  let skillRows = 0;
  let toolRows = 0;
  let exactMatch = 0;
  let otherRevisionsCached = 0;
  let noLocalCopy = 0;
  let incompleteInventory = 0;
  let inventoryErrorCount = 0;
  let stalePreview = 0;
  let notChecked = 0;

  const rows: ImportCachePinAlternativeRow[] = preview.rows.map((row, idx) => {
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
    const requestedCommit = cleanText(row.commit);
    let status: CachePinAlternativeStatus = "not-checked";
    let explanation =
      "No offline folder pin inventory was supplied for this preview.";
    let exactFileCount: number | null = null;
    let alternatives: readonly CachedCommitAlternative[] = Object.freeze([]);
    let errorMessage: string | null = null;

    if (inventoryState === "stale-preview") {
      status = "stale-preview";
      explanation =
        "The supplied inventory belongs to a different preview and was not applied.";
    } else if (inventoryState === "error") {
      status = "inventory-error";
      errorMessage = inventoryError;
      explanation =
        "The cache inventory could not be read, so this is an inventory error and not a confirmed miss.";
    } else if (
      inventoryState === "applied" ||
      inventoryState === "incomplete"
    ) {
      const normalized = normalizeIdentity({
        repository: row.repo,
        folder: row.path,
        commit: row.commit,
      });

      if (normalized === null) {
        status = "inventory-error";
        errorMessage =
          "Skill revision identity is not valid for exact cache matching.";
        explanation =
          "The skill identity could not be matched exactly against the cache inventory.";
      } else if (indexed === null) {
        status = "incomplete-inventory";
        errorMessage = inventoryError;
        explanation =
          "The cache inventory is incomplete, so absence of this skill folder cannot be confirmed.";
      } else {
        const key = pinKey(normalized);
        const exactResult = indexed.exact.get(key);
        const folderState = indexed.byFolder.get(
          folderKey(normalized.repository, normalized.folder),
        );

        if (exactResult?.status === "available") {
          status = "exact-match";
          exactFileCount = exactResult.folder.files.length;
          explanation =
            "The exact requested commit is cached locally. Cache status does not prove approval or trust.";
        } else if (exactResult?.status === "error") {
          status = "inventory-error";
          errorMessage = formatErrorMessage(exactResult.error);
          alternatives = collectAlternatives(folderState, normalized.commit);
          explanation =
            alternatives.length > 0
              ? "The cache inventory failed while checking the requested commit. Other cached commits are listed as informational alternatives only and are never substituted."
              : "The cache inventory failed while checking the requested commit; this is not a confirmed miss.";
        } else if (exactResult?.status === "missing") {
          alternatives = collectAlternatives(folderState, normalized.commit);
          const otherErrors = hasOtherFolderErrors(
            folderState,
            normalized.commit,
          );
          if (alternatives.length > 0) {
            status = "other-revisions-cached";
            explanation =
              "The requested imported revision is missing locally, but other cached commits of this exact repository and folder exist. They are informational alternatives only and are never substituted.";
          } else if (inventoryState === "incomplete" || otherErrors) {
            status = "incomplete-inventory";
            explanation =
              "The requested commit was not found, but the inventory is incomplete or had unreadable entries for this folder, so having no local copy cannot be confirmed.";
          } else {
            status = "no-local-copy";
            explanation =
              "Confirmed miss: no cached revision of this exact repository and folder exists locally at all.";
          }
        } else {
          // Exact pin was omitted from the supplied inventory entries.
          alternatives = collectAlternatives(folderState, normalized.commit);
          status = "incomplete-inventory";
          explanation =
            alternatives.length > 0
              ? "The requested commit was not checked in the supplied inventory, so absence is not confirmed. Other cached commits of this exact repository and folder are shown as informational alternatives only."
              : "The requested commit was not checked in the supplied inventory, so this is an incomplete inventory rather than a confirmed miss.";
        }
      }
    }

    switch (status) {
      case "exact-match":
        exactMatch += 1;
        break;
      case "other-revisions-cached":
        otherRevisionsCached += 1;
        break;
      case "no-local-copy":
        noLocalCopy += 1;
        break;
      case "incomplete-inventory":
        incompleteInventory += 1;
        break;
      case "inventory-error":
        inventoryErrorCount += 1;
        break;
      case "stale-preview":
        stalePreview += 1;
        break;
      case "not-checked":
        notChecked += 1;
        break;
    }

    return Object.freeze({
      kind: "skill" as const,
      rowPosition,
      name: cleanText(row.name),
      provider: cleanText(row.provider),
      repo: cleanText(row.repo),
      path: cleanText(row.path),
      requestedCommit,
      status,
      statusLabel: statusLabel(status),
      explanation,
      exactFileCount,
      alternatives,
      errorMessage,
    });
  });

  return Object.freeze({
    readOnly: true,
    informationalOnly: true,
    neverSubstitutes: true,
    previewId,
    beltName: cleanText(preview.belt.name),
    beltVersion: cleanText(preview.belt.version),
    inventoryState,
    inventoryError,
    counts: Object.freeze({
      totalRows: rows.length,
      skillRows,
      toolRows,
      exactMatch,
      otherRevisionsCached,
      noLocalCopy,
      incompleteInventory,
      inventoryError: inventoryErrorCount,
      stalePreview,
      notChecked,
    }),
    rows: Object.freeze(rows),
  });
}

function renderRow(row: ImportCachePinAlternativeRow): ViewNode {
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
    el("dt", {}, "Requested commit (required)"),
    el("dd", {}, el("strong", {}, el("code", {}, row.requestedCommit))),
    el("dt", {}, "Repository"),
    el("dd", {}, row.repo),
    el("dt", {}, "Folder"),
    el("dd", {}, row.path),
    el("dt", {}, "Availability status"),
    el("dd", {}, row.statusLabel),
    el("dt", {}, "Explanation"),
    el("dd", {}, row.explanation),
  ];

  if (row.status === "exact-match" && row.exactFileCount !== null) {
    details.push(
      el("dt", {}, "Cached files"),
      el("dd", {}, String(row.exactFileCount)),
    );
  }

  if (row.errorMessage !== null) {
    details.push(
      el("dt", {}, "Inventory error detail"),
      el("dd", { class: "error" }, row.errorMessage),
    );
  }

  if (row.alternatives.length > 0) {
    details.push(
      el(
        "dt",
        {},
        "Other cached commits (informational only — not substituted)",
      ),
      el(
        "dd",
        {},
        el(
          "ul",
          {},
          ...row.alternatives.map((alt) =>
            el(
              "li",
              {},
              el("code", {}, alt.commit),
              ` (${alt.fileCount} ${alt.fileCount === 1 ? "file" : "files"} cached; informational only)`,
            ),
          ),
        ),
      ),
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

function buildAlternativesSection(
  report: ImportCachePinAlternativesReport,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Cached revision alternatives (informational only)"),
    el("p", {}, CACHE_PIN_ALTERNATIVES_DISCLAIMER),
    el("p", {}, CACHE_HIT_DISCLAIMER),
  ];

  if (report.inventoryState === "stale-preview") {
    children.push(
      el(
        "p",
        {},
        "The supplied offline pin inventory is not for this preview.",
      ),
    );
  } else if (
    report.inventoryState === "error" &&
    report.inventoryError !== null
  ) {
    children.push(
      el("p", { class: "error" }, `Inventory error: ${report.inventoryError}`),
    );
  } else if (report.inventoryState === "incomplete") {
    children.push(
      el(
        "p",
        { class: "error" },
        report.inventoryError !== null
          ? `Incomplete inventory: ${report.inventoryError}`
          : "Incomplete inventory: absence of missing commits cannot be confirmed.",
      ),
    );
  } else if (report.inventoryState === "none") {
    children.push(
      el(
        "p",
        {},
        "No offline folder pin inventory was supplied for this preview.",
      ),
    );
  }

  if (report.counts.skillRows > 0) {
    children.push(
      el(
        "p",
        {},
        `Exact matches: ${report.counts.exactMatch}; Missing revision (other commits cached): ${report.counts.otherRevisionsCached}; No local copy: ${report.counts.noLocalCopy}; Incomplete inventory: ${report.counts.incompleteInventory}; Inventory errors: ${report.counts.inventoryError}; Stale preview: ${report.counts.stalePreview}; Not checked: ${report.counts.notChecked}.`,
      ),
    );
  }

  if (report.rows.length > 0) {
    children.push(el("ol", {}, ...report.rows.map(renderRow)));
  }

  return el(
    "section",
    { "aria-label": "Cached revision alternatives" },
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

function toBaseOptions(
  options?: ImportReviewCachePinAlternativesOptions,
): ImportReviewOfflineAvailabilityOptions | undefined {
  if (!options) return undefined;
  const inventory = options.inventory;
  const safeInventory =
    inventory !== null &&
    inventory !== undefined &&
    inventory.complete === true &&
    !("error" in inventory) &&
    Array.isArray(inventory.entries) &&
    !indexInventoryEntries(inventory.entries).hadMalformedEntry
      ? inventory
      : null;
  return {
    previewId: options.previewId,
    notice: options.notice,
    inventory: safeInventory,
  };
}

/**
 * Compose the import review offline availability view with a read-only
 * companion section explaining missing imported revisions vs no local copy
 * while preserving every existing review action.
 */
export function importReviewCachePinAlternativesView(
  result: ImportResult,
  options?: ImportReviewCachePinAlternativesOptions,
): PickerView {
  const base = importReviewOfflineAvailabilityView(
    result,
    toBaseOptions(options),
  );
  if (result.status !== "preview") {
    return base;
  }

  const report = analyzeImportCachePinAlternatives(result, options);
  const section = buildAlternativesSection(report);

  return {
    title: base.title,
    body: insertBeforeForms(base.body, section),
    announcement: base.announcement,
  };
}

/**
 * Delegate existing review actions directly to
 * readImportReviewOfflineAvailabilityAction while preserving the companion
 * alternatives view on refreshed and cancelled responses.
 */
export function readImportReviewCachePinAlternativesAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewCachePinAlternativesOptions,
): ImportReviewActionResult {
  const outcome = readImportReviewOfflineAvailabilityAction(
    values,
    result,
    toBaseOptions(options),
  );
  if (outcome.status === "continue" || result.status !== "preview") {
    return outcome;
  }

  return {
    ...outcome,
    view: importReviewCachePinAlternativesView(result, {
      ...options,
      notice: outcome.message,
    }),
  };
}

export { importPreviewBinding };
