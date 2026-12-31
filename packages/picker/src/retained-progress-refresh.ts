import type {
  SearchSource,
  SkippedSource,
  StartTimer,
} from "../../core/src/parallel-search.ts";
import type { PickerView } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  type ItemInSession,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";
import {
  composeRetainedSearchView,
  type ResultToUsageIds,
  type RetainedSearchBadge,
  type RetainedSearchSnapshot,
} from "./retained-search-badges.ts";
import {
  searchWithProgress,
  type SearchProgressSnapshot,
} from "./search-progress-selection.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type RetainedProgressSnapshot = {
  readonly text: string;
  readonly rows: readonly ResultRow[];
  readonly pendingSources: readonly string[];
  readonly skipped: readonly SkippedSource[];
  readonly selectedIds: readonly string[];
  readonly unresolvedSelectionIds: readonly string[];
  readonly matched: readonly RetainedSearchBadge[];
  readonly retainedItems: readonly RetainedItem[];
  readonly newSession: NewSessionSupport;
  readonly view: PickerView;
  readonly retainedAnnouncement: string | null;
};

export type RetainedProgressOptions<I, R> = {
  readonly text: string;
  readonly sources: readonly SearchSource<I, R>[];
  readonly input: I;
  readonly timeLimitMs: number;
  readonly rowFromResult: (result: R, source: string) => ResultRow;
  readonly resultToUsageIds: ResultToUsageIds;
  readonly observations?: readonly ItemInSession[];
  readonly retainedSnapshot?: RetainedSearchSnapshot;
  readonly selectedIds?: readonly string[];
  readonly newSession: NewSessionSupport;
  readonly onUpdate?: (snapshot: RetainedProgressSnapshot) => void;
  readonly startTimer?: StartTimer;
};

export type RetainedProgressController = {
  readonly start: () => Promise<RetainedProgressSnapshot>;
  readonly snapshot: () => RetainedProgressSnapshot;
  readonly updateObservations: (
    observations: readonly ItemInSession[],
  ) => RetainedProgressSnapshot;
  readonly updateRetainedSnapshot: (
    retainedSnapshot: RetainedSearchSnapshot,
  ) => RetainedProgressSnapshot;
  readonly updateNewSession: (
    newSession: NewSessionSupport,
  ) => RetainedProgressSnapshot;
  readonly setSelectedIds: (
    selectedIds: readonly string[],
  ) => RetainedProgressSnapshot;
};

const CLEARED_ANNOUNCEMENT = "No unloaded items remain in context.";

function cloneNewSession(support: NewSessionSupport): NewSessionSupport {
  return support.supported
    ? { supported: true }
    : { supported: false, reason: support.reason };
}

function cloneMapping(mapping: ResultToUsageIds): Map<string, string> {
  const copy = new Map<string, string>();
  if (mapping instanceof Map) {
    for (const [key, value] of mapping) {
      copy.set(key, value);
    }
    return copy;
  }
  for (const [key, value] of Object.entries(mapping)) {
    copy.set(key, value);
  }
  return copy;
}

function cloneRetainedSnapshot(
  snapshot: RetainedSearchSnapshot,
): RetainedSearchSnapshot {
  return {
    staying: snapshot.staying.map((item) => ({ ...item })),
  };
}

function retainedSignature(items: readonly RetainedItem[]): string {
  const sorted = [...items].sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  return JSON.stringify(
    sorted.map((item) => [item.id, item.kind, item.name, item.tokens]),
  );
}

function newSessionSignature(support: NewSessionSupport): string {
  return JSON.stringify(
    support.supported
      ? { supported: true }
      : { supported: false, reason: support.reason },
  );
}

function unsupportedGuidance(reason: string): string {
  const trimmed = reason.trim();
  const base =
    trimmed.length === 0
      ? "Starting a new session is not supported here."
      : trimmed.endsWith(".")
        ? trimmed
        : `${trimmed}.`;
  return `${base} Start a new session in your agent.`;
}

function buildRetainedNote(
  items: readonly RetainedItem[],
  newSession: NewSessionSupport,
): string | null {
  const base = retainedAnnouncement(items);
  if (base === null) return null;
  if (newSession.supported) return base;
  return `${base} ${unsupportedGuidance(newSession.reason)}`;
}

function joinAnnouncements(
  base: string | null,
  note: string | null,
): string | null {
  if (note === null) return base;
  if (base === null) return note;
  return `${base} ${note}`;
}

function initialProgress<I, R>(
  options: RetainedProgressOptions<I, R>,
  selectedIds: readonly string[],
): SearchProgressSnapshot {
  const pendingSources = options.sources.map((source) => source.source);
  const state: SearchState = {
    state: "results",
    text: options.text,
    rows: [],
    skipped: [],
    selectedIds: [...selectedIds],
    pendingSources,
    unresolvedSelectionIds: [],
  };
  return {
    text: options.text,
    rows: [],
    pendingSources,
    skipped: [],
    selectedIds: [...selectedIds],
    unresolvedSelectionIds: [],
    view: searchView(state),
  };
}

/**
 * Compose progressive search updates with retained-item badges and the
 * new-session offer. Session observations, new-session support, and checkbox
 * selections can each change independently without resetting one another.
 *
 * Announcements identify which matched retained items still count without
 * repeating an unchanged list on every source update. Never starts a session.
 */
export function createRetainedProgressController<I, R>(
  options: RetainedProgressOptions<I, R>,
): RetainedProgressController {
  if (
    options.observations !== undefined &&
    options.retainedSnapshot !== undefined
  ) {
    throw new TypeError(
      "Provide either observations or retainedSnapshot, not both",
    );
  }

  const resultToUsageIds = cloneMapping(options.resultToUsageIds);
  const initialSelectedIds = [...new Set(options.selectedIds ?? [])];
  let currentSelectedIds = [...initialSelectedIds];
  let currentRetained: RetainedSearchSnapshot =
    options.observations !== undefined
      ? { staying: findRetained(options.observations) }
      : options.retainedSnapshot !== undefined
        ? cloneRetainedSnapshot(options.retainedSnapshot)
        : { staying: [] };
  let currentNewSession = cloneNewSession(options.newSession);
  let latestProgress = initialProgress(options, currentSelectedIds);

  let lastRetainedSig: string | null = null;
  let lastHadRetained = false;
  let lastNewSessionSig: string | null = null;

  const computeUnresolved = (): string[] => {
    const initialSet = new Set(initialSelectedIds);
    const sameSelection =
      currentSelectedIds.length === initialSelectedIds.length &&
      currentSelectedIds.every((id) => initialSet.has(id));
    if (sameSelection) {
      return [...latestProgress.unresolvedSelectionIds];
    }
    if (
      latestProgress.pendingSources.length > 0 ||
      latestProgress.skipped.length > 0
    ) {
      return [];
    }
    const rowIds = new Set(latestProgress.rows.map((row) => row.id));
    return currentSelectedIds.filter(
      (id) =>
        !rowIds.has(id) && latestProgress.unresolvedSelectionIds.includes(id),
    );
  };

  const buildSnapshot = (
    advanceAnnouncement: boolean,
  ): RetainedProgressSnapshot => {
    const unresolvedSelectionIds = computeUnresolved();
    const searchState: SearchState = {
      state: "results",
      text: latestProgress.text,
      rows: latestProgress.rows,
      skipped: latestProgress.skipped,
      selectedIds: [...currentSelectedIds],
      pendingSources: latestProgress.pendingSources,
      unresolvedSelectionIds,
    };

    const composed = composeRetainedSearchView({
      searchState,
      retainedSnapshot: currentRetained,
      resultToUsageIds,
      newSession: currentNewSession,
    });

    const baseAnnouncement = searchView(searchState).announcement;
    const currentSig = retainedSignature(composed.retainedItems);
    const currentNewSessionSig = newSessionSignature(currentNewSession);
    const hasRetained = composed.retainedItems.length > 0;
    const retainedChanged = currentSig !== lastRetainedSig;
    const newSessionChanged = currentNewSessionSig !== lastNewSessionSig;

    let note: string | null = null;
    if (advanceAnnouncement) {
      if (hasRetained && (retainedChanged || newSessionChanged)) {
        note = buildRetainedNote(composed.retainedItems, currentNewSession);
        lastRetainedSig = currentSig;
        lastHadRetained = true;
        lastNewSessionSig = currentNewSessionSig;
      } else if (!hasRetained && lastHadRetained) {
        note = CLEARED_ANNOUNCEMENT;
        lastRetainedSig = currentSig;
        lastHadRetained = false;
        lastNewSessionSig = currentNewSessionSig;
      } else if (!hasRetained) {
        lastRetainedSig = currentSig;
        lastNewSessionSig = currentNewSessionSig;
      }
    }

    const view: PickerView = {
      title: composed.view.title,
      body: composed.view.body,
      announcement: joinAnnouncements(baseAnnouncement, note),
    };

    return {
      text: latestProgress.text,
      rows: latestProgress.rows,
      pendingSources: latestProgress.pendingSources,
      skipped: latestProgress.skipped,
      selectedIds: [...currentSelectedIds],
      unresolvedSelectionIds,
      matched: composed.matched,
      retainedItems: composed.retainedItems,
      newSession: cloneNewSession(currentNewSession),
      view,
      retainedAnnouncement: note,
    };
  };

  const emit = (): RetainedProgressSnapshot => {
    const next = buildSnapshot(true);
    options.onUpdate?.(next);
    return next;
  };

  return {
    start() {
      return searchWithProgress({
        text: options.text,
        sources: options.sources,
        input: options.input,
        timeLimitMs: options.timeLimitMs,
        selectedIds: initialSelectedIds,
        rowFromResult: options.rowFromResult,
        ...(options.startTimer === undefined
          ? {}
          : { startTimer: options.startTimer }),
        onUpdate(progress) {
          latestProgress = progress;
          emit();
        },
      }).then((finalProgress) => {
        latestProgress = finalProgress;
        return buildSnapshot(true);
      });
    },
    snapshot() {
      return buildSnapshot(false);
    },
    updateObservations(observations) {
      currentRetained = { staying: findRetained(observations) };
      return emit();
    },
    updateRetainedSnapshot(retainedSnapshot) {
      currentRetained = cloneRetainedSnapshot(retainedSnapshot);
      return emit();
    },
    updateNewSession(newSession) {
      currentNewSession = cloneNewSession(newSession);
      return emit();
    },
    setSelectedIds(selectedIds) {
      currentSelectedIds = [...new Set(selectedIds)];
      return emit();
    },
  };
}
