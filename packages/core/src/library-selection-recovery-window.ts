import type { LibraryEntry } from "./belt-library.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
} from "./library-revision-selection.ts";

export type LibrarySelectionRecoverySnapshot = {
  lastConfirmed: LibraryEntry;
  current: LibraryEntry | null;
  interrupted: boolean;
};

export type LibrarySelectionRecoveryResult =
  | {
      status: "unchanged" | "revised";
      recovered: boolean;
      entry: LibraryEntry;
      differences: { text: boolean; version: boolean; origin: boolean };
      lastConfirmed: LibraryEntry;
      current: LibraryEntry;
    }
  | {
      status: "missing";
      recovered: boolean;
      lastConfirmed: LibraryEntry;
      current: null;
    }
  | {
      status: "alternative";
      recovered: boolean;
      alternative: LibraryEntry;
      lastConfirmed: LibraryEntry;
      current: null;
    }
  | {
      status: "incomplete";
      recovered: false;
      reason: "read-failed" | "unreadable-records";
      unreadable: readonly string[];
      lastConfirmed: LibraryEntry;
      current: null;
    };

export type LibrarySelectionRecoveryWindow = {
  check(
    library: LibraryRevisionReader,
  ): Promise<LibrarySelectionRecoveryResult>;
  snapshot(): LibrarySelectionRecoverySnapshot;
};

function cloneEntry(entry: LibraryEntry): LibraryEntry {
  return { ...entry };
}

/**
 * Track a selected library copy across temporary read failures without
 * presenting the last confirmed selection as current or switching origins.
 */
export function createLibrarySelectionRecoveryWindow(
  selected: LibraryEntry,
): LibrarySelectionRecoveryWindow {
  let lastConfirmed = cloneEntry(selected);
  let current: LibraryEntry | null = cloneEntry(selected);
  let interrupted = false;
  let queue: Promise<void> = Promise.resolve();

  function snapshot(): LibrarySelectionRecoverySnapshot {
    return {
      lastConfirmed: cloneEntry(lastConfirmed),
      current: current ? cloneEntry(current) : null,
      interrupted,
    };
  }

  async function runCheck(
    library: LibraryRevisionReader,
  ): Promise<LibrarySelectionRecoveryResult> {
    const outcome = await reconcileLibraryRevisionSelection(
      lastConfirmed,
      library,
    );

    if (outcome.status === "incomplete") {
      interrupted = true;
      current = null;
      return {
        status: "incomplete",
        recovered: false,
        reason: outcome.reason,
        unreadable: [...outcome.unreadable],
        lastConfirmed: cloneEntry(lastConfirmed),
        current: null,
      };
    }

    const recovered = interrupted;
    interrupted = false;

    if (outcome.status === "missing") {
      current = null;
      return {
        status: "missing",
        recovered,
        lastConfirmed: cloneEntry(lastConfirmed),
        current: null,
      };
    }

    if (outcome.status === "alternative") {
      current = null;
      return {
        status: "alternative",
        recovered,
        alternative: cloneEntry(outcome.alternative),
        lastConfirmed: cloneEntry(lastConfirmed),
        current: null,
      };
    }

    if (outcome.entry.origin !== lastConfirmed.origin) {
      current = null;
      return {
        status: "alternative",
        recovered,
        alternative: cloneEntry(outcome.entry),
        lastConfirmed: cloneEntry(lastConfirmed),
        current: null,
      };
    }

    lastConfirmed = cloneEntry(outcome.entry);
    current = cloneEntry(outcome.entry);
    return {
      status: outcome.status,
      recovered,
      entry: cloneEntry(outcome.entry),
      differences: { ...outcome.differences },
      lastConfirmed: cloneEntry(lastConfirmed),
      current: cloneEntry(outcome.entry),
    };
  }

  function check(
    library: LibraryRevisionReader,
  ): Promise<LibrarySelectionRecoveryResult> {
    const next = queue.then(() => runCheck(library));
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  return { check, snapshot };
}
