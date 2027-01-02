import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";
import {
  compareLibraryOriginCopies,
  type LibraryCopyComparisonHandle,
  type LibraryOriginCopyComparison,
  type LibraryOriginCopyState,
} from "./library-origin-copy-comparison.ts";
import {
  reviewLibraryPortability,
  type LibraryPortabilityEntryReview,
  type PortabilityReviewLibrary,
} from "./library-portability-review.ts";

export type LibraryOriginPortabilitySide = {
  origin: BeltOrigin;
  id: string;
  status: "available" | "unavailable";
  copy: LibraryOriginCopyState;
  portability?: LibraryPortabilityEntryReview;
  reason?: "unreadable" | "revision-changed" | "identity-mismatch";
};

export type LibraryOriginPortabilityMatrix = {
  name: string;
  status: "available" | "unavailable";
  exportCleared: false;
  comparison: LibraryOriginCopyComparison;
  byOrigin: {
    saved: LibraryOriginPortabilitySide;
    imported: LibraryOriginPortabilitySide;
  };
};

function isSameRevision(
  copy: LibraryOriginCopyState,
  entry: LibraryEntry | undefined,
  origin: BeltOrigin,
): boolean {
  return (
    copy.status === "present" &&
    entry !== undefined &&
    entry.id === copy.id &&
    entry.origin === origin &&
    entry.name === copy.name &&
    entry.version === copy.version &&
    entry.text === copy.text
  );
}

function joinSide(
  copy: LibraryOriginCopyState,
  origin: BeltOrigin,
  entry: LibraryPortabilityEntryReview | undefined,
): LibraryOriginPortabilitySide {
  const id = copy.id;
  if (copy.status !== "present") {
    return { origin, id, status: "unavailable", copy, reason: "unreadable" };
  }
  if (copy.origin !== origin) {
    return {
      origin,
      id,
      status: "unavailable",
      copy,
      reason: "identity-mismatch",
    };
  }
  if (
    !entry ||
    entry.id !== copy.id ||
    entry.origin !== origin ||
    entry.name !== copy.name ||
    entry.version !== copy.version
  ) {
    return {
      origin,
      id,
      status: "unavailable",
      copy,
      reason: "revision-changed",
    };
  }
  return { origin, id, status: "available", copy, portability: entry };
}

/** Compare same-name copies and attach portability findings only for the exact revision read. */
export async function reviewLibraryOriginPortabilityMatrix(
  comparisonLibrary: LibraryCopyComparisonHandle,
  portabilityLibrary: PortabilityReviewLibrary,
  name: string,
): Promise<LibraryOriginPortabilityMatrix> {
  const comparison = await compareLibraryOriginCopies(comparisonLibrary, name);
  let listing:
    Awaited<ReturnType<PortabilityReviewLibrary["list"]>> | undefined;
  const review = await reviewLibraryPortability({
    async list() {
      listing = await portabilityLibrary.list();
      return listing;
    },
  });
  const entries = [...review.entries];
  const find = (copy: LibraryOriginCopyState, origin: BeltOrigin) => {
    if (copy.status !== "present") return undefined;
    const entry = entries.find(
      (candidate) =>
        candidate.id === copy.id &&
        candidate.origin === origin &&
        candidate.name === copy.name &&
        candidate.version === copy.version,
    );
    if (!entry) return undefined;
    const listed = listing?.entries.find(
      (candidate) => candidate.id === entry.id,
    );
    return isSameRevision(copy, listed, origin) ? entry : undefined;
  };

  const saved = joinSide(
    comparison.saved,
    "saved",
    find(comparison.saved, "saved"),
  );
  const imported = joinSide(
    comparison.imported,
    "imported",
    find(comparison.imported, "imported"),
  );
  return {
    name,
    status:
      saved.status === "available" && imported.status === "available"
        ? "available"
        : "unavailable",
    exportCleared: false,
    comparison,
    byOrigin: { saved, imported },
  };
}
