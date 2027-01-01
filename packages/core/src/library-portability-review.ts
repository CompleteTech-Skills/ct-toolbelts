import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";
import { compareBeltPortability } from "./belt-portability-diagnostics.ts";
import type { BeltProblem } from "./belt-reader.ts";

export const EXPORT_CLEARANCE_NOTICE =
  "Passing format checks alone does not clear a belt for export. Review linked repositories, commits, tool origins, and safety separately before sharing.";

export type PortabilityReviewLibrary = {
  list(): Promise<{
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  }>;
};

export type LibraryListingFailure = {
  message: string;
  code?: string;
};

export type LibraryPortabilityEntryReview = {
  id: string;
  origin: BeltOrigin;
  name: string;
  version: string;
  storedAt: string;
  formatPortable: boolean;
  needsEditing: boolean;
  exportCleared: false;
  sharedProblems: BeltProblem[];
  localOnlyProblems: BeltProblem[];
  portableOnlyProblems: BeltProblem[];
};

export type LibraryPortabilityReviewSummary = {
  total: number;
  formatPortable: number;
  needsEditing: number;
  saved: number;
  imported: number;
  unreadable: number;
  listingFailed: boolean;
};

export type LibraryPortabilityReview = {
  ok: boolean;
  exportCleared: false;
  notice: typeof EXPORT_CLEARANCE_NOTICE;
  byOrigin: {
    saved: LibraryPortabilityEntryReview[];
    imported: LibraryPortabilityEntryReview[];
  };
  entries: LibraryPortabilityEntryReview[];
  unreadable: string[];
  listError?: LibraryListingFailure;
  summary: LibraryPortabilityReviewSummary;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isBeltOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

function compareReviewedEntries(
  a: LibraryPortabilityEntryReview,
  b: LibraryPortabilityEntryReview,
): number {
  return (
    compareText(a.name, b.name) ||
    compareText(a.origin, b.origin) ||
    compareText(a.version, b.version) ||
    compareText(a.id, b.id)
  );
}

function toListingFailure(error: unknown): LibraryListingFailure {
  if (error && typeof error === "object") {
    const err = error as { message?: unknown; code?: unknown };
    const message =
      typeof err.message === "string" && err.message.length > 0
        ? err.message
        : String(error);
    if (typeof err.code === "string" && err.code.length > 0) {
      return { message, code: err.code };
    }
    return { message };
  }
  return { message: String(error) };
}

/**
 * Read the library listing and run portability comparison on every readable
 * entry without modifying files or performing export or network operations.
 *
 * Passing format checks alone never clears a belt for export.
 */
export async function reviewLibraryPortability(
  library: PortabilityReviewLibrary,
): Promise<LibraryPortabilityReview> {
  let listing: {
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  };
  try {
    listing = await library.list();
  } catch (error) {
    return {
      ok: false,
      exportCleared: false,
      notice: EXPORT_CLEARANCE_NOTICE,
      byOrigin: { saved: [], imported: [] },
      entries: [],
      unreadable: [],
      listError: toListingFailure(error),
      summary: {
        total: 0,
        formatPortable: 0,
        needsEditing: 0,
        saved: 0,
        imported: 0,
        unreadable: 0,
        listingFailed: true,
      },
    };
  }

  const unreadable = [...listing.unreadable].sort(compareText);
  const saved: LibraryPortabilityEntryReview[] = [];
  const imported: LibraryPortabilityEntryReview[] = [];

  for (const record of listing.entries) {
    if (
      !isBeltOrigin(record.origin) ||
      typeof record.id !== "string" ||
      typeof record.name !== "string" ||
      typeof record.version !== "string" ||
      typeof record.storedAt !== "string" ||
      typeof record.text !== "string"
    ) {
      unreadable.push(
        typeof record.id === "string" && record.id.length > 0
          ? record.id
          : "invalid-library-entry",
      );
      continue;
    }

    const diagnostics = compareBeltPortability(record.text);
    const reviewed: LibraryPortabilityEntryReview = {
      id: record.id,
      origin: record.origin,
      name: record.name,
      version: record.version,
      storedAt: record.storedAt,
      formatPortable: diagnostics.ok,
      needsEditing: !diagnostics.ok,
      exportCleared: false,
      sharedProblems: diagnostics.sharedProblems,
      localOnlyProblems: diagnostics.localOnlyProblems,
      portableOnlyProblems: diagnostics.portableOnlyProblems,
    };

    if (record.origin === "saved") saved.push(reviewed);
    else imported.push(reviewed);
  }

  saved.sort(compareReviewedEntries);
  imported.sort(compareReviewedEntries);
  unreadable.sort(compareText);

  const entries = [...saved, ...imported].sort(compareReviewedEntries);
  const formatPortable = entries.filter((entry) => entry.formatPortable).length;
  const needsEditing = entries.length - formatPortable;

  return {
    ok: unreadable.length === 0 && needsEditing === 0,
    exportCleared: false,
    notice: EXPORT_CLEARANCE_NOTICE,
    byOrigin: { saved, imported },
    entries,
    unreadable,
    summary: {
      total: entries.length,
      formatPortable,
      needsEditing,
      saved: saved.length,
      imported: imported.length,
      unreadable: unreadable.length,
      listingFailed: false,
    },
  };
}
