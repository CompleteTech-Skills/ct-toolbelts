import type { LibraryEntry } from "../../core/src/belt-library.ts";
import type { LibraryRevisionReader } from "../../core/src/library-revision-selection.ts";
import {
  readConsistentLibraryComparison,
  type LibraryComparisonReader,
} from "./library-comparison-read-consistency.ts";
import {
  reviewLibraryRevisionText,
  type LibraryRevisionTextReview,
} from "./library-revision-text-review.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type PairedLibrarySelection = {
  saved: LibraryEntry;
  imported: LibraryEntry;
};

export type PairedSideRefreshReason =
  "replaced" | "disappeared" | "unreadable" | "invalid-comparison";

export type PairedSideReadyStatus =
  "unchanged" | "text-only" | "definition-changed";

export type PairedSideReady = {
  side: "saved" | "imported";
  status: PairedSideReadyStatus;
  origin: LibraryEntry["origin"];
  name: string;
  version: string;
  baseline: LibraryEntry;
  current: LibraryEntry;
  review: LibraryRevisionTextReview;
};

export type PairedSideRefresh = {
  side: "saved" | "imported";
  status: "refresh";
  reason: PairedSideRefreshReason;
  origin: LibraryEntry["origin"];
  name: string;
  version: string;
  baseline: LibraryEntry;
  current?: LibraryEntry;
  review?: LibraryRevisionTextReview;
};

export type PairedSideDeferred = {
  side: "saved" | "imported";
  status: "deferred";
  origin: LibraryEntry["origin"];
  name: string;
  version: string;
  baseline: LibraryEntry;
};

export type PairedCopyComparison =
  PairedSideReady | PairedSideRefresh | PairedSideDeferred;

export type PairedLibraryRevisionComparison =
  | {
      status: "ready";
      saved: PairedSideReady;
      imported: PairedSideReady;
      view: PickerView;
    }
  | {
      status: "refresh";
      refreshSide: "saved" | "imported";
      reason: PairedSideRefreshReason;
      saved: PairedCopyComparison;
      imported: PairedCopyComparison;
      view: PickerView;
    };

function captureEntry(entry: LibraryEntry): LibraryEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    storedAt: entry.storedAt,
    name: entry.name,
    version: entry.version,
    text: entry.text,
  };
}

function snapshotReader(entry: LibraryEntry): LibraryRevisionReader {
  const captured = captureEntry(entry);
  return {
    async list() {
      return { entries: [captured], unreadable: [] };
    },
  };
}

function sideLabel(side: "saved" | "imported"): string {
  return side === "saved" ? "Saved" : "Imported";
}

function describeCopy(copy: PairedCopyComparison): string {
  const label = `${sideLabel(copy.side)} copy (${copy.name} ${copy.version})`;
  switch (copy.status) {
    case "unchanged":
      return `${label}: unchanged.`;
    case "text-only":
      return `${label}: formatting only changed; the parsed belt definition is unchanged.`;
    case "definition-changed":
      return `${label}: item content or belt definition changed. Review before using it.`;
    case "deferred":
      return `${label}: requires a fresh read together with the other copy before comparing.`;
    case "refresh":
      switch (copy.reason) {
        case "replaced":
          return `${label}: requires a fresh read because the record was replaced between reads.`;
        case "disappeared":
          return `${label}: requires a fresh read because the record disappeared.`;
        case "unreadable":
          return `${label}: requires a fresh read because the record could not be read.`;
        case "invalid-comparison":
          return `${label}: requires a fresh read because one revision could not be parsed for comparison.`;
      }
  }
}

function screen(title: string, ...body: ViewNode[]): PickerView {
  return { title, body, announcement: null };
}

function buildRefreshResult(
  refreshSide: "saved" | "imported",
  reason: PairedSideRefreshReason,
  savedBaseline: LibraryEntry,
  importedBaseline: LibraryEntry,
  extra?: { current?: LibraryEntry; review?: LibraryRevisionTextReview },
): PairedLibraryRevisionComparison {
  const refreshEntry: PairedSideRefresh = {
    side: refreshSide,
    status: "refresh",
    reason,
    origin:
      refreshSide === "saved" ? savedBaseline.origin : importedBaseline.origin,
    name: refreshSide === "saved" ? savedBaseline.name : importedBaseline.name,
    version:
      refreshSide === "saved"
        ? savedBaseline.version
        : importedBaseline.version,
    baseline: refreshSide === "saved" ? savedBaseline : importedBaseline,
    ...(extra?.current ? { current: extra.current } : {}),
    ...(extra?.review ? { review: extra.review } : {}),
  };
  const deferredSide = refreshSide === "saved" ? "imported" : "saved";
  const deferredBaseline =
    deferredSide === "saved" ? savedBaseline : importedBaseline;
  const deferredEntry: PairedSideDeferred = {
    side: deferredSide,
    status: "deferred",
    origin: deferredBaseline.origin,
    name: deferredBaseline.name,
    version: deferredBaseline.version,
    baseline: deferredBaseline,
  };
  const saved = refreshSide === "saved" ? refreshEntry : deferredEntry;
  const imported = refreshSide === "imported" ? refreshEntry : deferredEntry;
  return {
    status: "refresh",
    refreshSide,
    reason,
    saved,
    imported,
    view: screen(
      "Library comparison",
      el(
        "p",
        {},
        "A stable comparison is not available. Refresh both copies before comparing.",
      ),
      el(
        "ul",
        {},
        el("li", {}, describeCopy(saved)),
        el("li", {}, describeCopy(imported)),
      ),
    ),
  };
}

function toReadySide(
  side: "saved" | "imported",
  baseline: LibraryEntry,
  current: LibraryEntry,
  review: LibraryRevisionTextReview,
): PairedSideReady | undefined {
  if (
    review.status !== "unchanged" &&
    review.status !== "text-only" &&
    review.status !== "definition-changed"
  ) {
    return undefined;
  }
  return {
    side,
    status: review.status,
    origin: current.origin,
    name: current.name,
    version: current.version,
    baseline,
    current,
    review,
  };
}

/**
 * Read both saved and imported copies consistently and classify each copy's
 * revision text change against its captured baseline entry.
 */
export async function comparePairedLibraryRevisions(
  baseline: PairedLibrarySelection,
  library: LibraryComparisonReader,
): Promise<PairedLibraryRevisionComparison> {
  const savedBaseline = captureEntry(baseline.saved);
  const importedBaseline = captureEntry(baseline.imported);

  if (savedBaseline.origin !== "saved") {
    return buildRefreshResult(
      "saved",
      "unreadable",
      savedBaseline,
      importedBaseline,
    );
  }
  if (importedBaseline.origin !== "imported") {
    return buildRefreshResult(
      "imported",
      "unreadable",
      savedBaseline,
      importedBaseline,
    );
  }

  const read = await readConsistentLibraryComparison(
    library,
    savedBaseline.id,
    importedBaseline.id,
  );
  if (read.status === "refresh") {
    return buildRefreshResult(
      read.side,
      read.reason,
      savedBaseline,
      importedBaseline,
    );
  }

  const savedCurrent = captureEntry(read.saved);
  const importedCurrent = captureEntry(read.imported);

  const [savedReview, importedReview] = await Promise.all([
    reviewLibraryRevisionText(savedBaseline, snapshotReader(savedCurrent)),
    reviewLibraryRevisionText(
      importedBaseline,
      snapshotReader(importedCurrent),
    ),
  ]);

  const savedSide = toReadySide(
    "saved",
    savedBaseline,
    savedCurrent,
    savedReview,
  );
  if (!savedSide) {
    return buildRefreshResult(
      "saved",
      savedReview.status === "invalid-comparison"
        ? "invalid-comparison"
        : "unreadable",
      savedBaseline,
      importedBaseline,
      { current: savedCurrent, review: savedReview },
    );
  }

  const importedSide = toReadySide(
    "imported",
    importedBaseline,
    importedCurrent,
    importedReview,
  );
  if (!importedSide) {
    return buildRefreshResult(
      "imported",
      importedReview.status === "invalid-comparison"
        ? "invalid-comparison"
        : "unreadable",
      savedBaseline,
      importedBaseline,
      { current: importedCurrent, review: importedReview },
    );
  }

  const summary =
    savedSide.name === importedSide.name &&
    savedSide.version === importedSide.version
      ? `Comparison of ${savedSide.name} (${savedSide.version}) against the captured saved and imported copies.`
      : `Comparison of saved ${savedSide.name} (${savedSide.version}) and imported ${importedSide.name} (${importedSide.version}) against the captured copies.`;

  return {
    status: "ready",
    saved: savedSide,
    imported: importedSide,
    view: screen(
      "Library comparison",
      el("p", {}, summary),
      el(
        "ul",
        {},
        el("li", {}, describeCopy(savedSide)),
        el("li", {}, describeCopy(importedSide)),
      ),
    ),
  };
}
