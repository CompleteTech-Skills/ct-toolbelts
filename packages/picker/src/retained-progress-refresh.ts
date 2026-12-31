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
  const staying = snapshot.staying.map((item) => ({ ...item }));
  const ids = new Set<string>();
  for (const item of staying) {
    if (!Number.isFinite(item.tokens) || item.tokens < 0) {
      throw new RangeError("Item tokens must be a finite, non-negative number");
    }
    if (ids.has(item.id)) {
      throw new RangeError(`Repeated item id: ${item.id}`);
    }
    ids.add(item.id);
  }
  return { staying };
}

function retainedIdentity(item: RetainedItem): string {
  return JSON.stringify([item.kind, item.id]);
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

/**
 * Compose progressive search updates with retained-item badges and the
 * new-session offer. Session observations, new-session support, and checkbox
 * selections can each change independently without resetting one another.
 *
 * Announcements identify which matched retained items still count without
 * repeating an unchanged list on every source update. Only the latest search
 * publishes updates. Superseded starts resolve with a read-only snapshot of
 * the current search. Never starts a session.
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
  let currentSelectedIds = [...new Set(options.selectedIds ?? [])];
  let currentRetained: RetainedSearchSnapshot =
    options.observations !== undefined
      ? { staying: findRetained(options.observations) }
      : options.retainedSnapshot !== undefined
        ? cloneRetainedSnapshot(options.retainedSnapshot)
        : { staying: [] };
  let currentNewSession = cloneNewSession(options.newSession);
  // Omitted items lose their badges, but only an explicit observation of
  // the same kind and ID can confirm that they no longer count.
  const outstanding = new Set(currentRetained.staying.map(retainedIdentity));
  const sessionStatus = () => {
    if (currentRetained.staying.length > 0) return "retained";
    return outstanding.size > 0 ? "unknown" : "clear";
  };

  let latestRun = 0;
  const initialProgress = (): Pick<
    SearchProgressSnapshot,
    "text" | "rows" | "pendingSources" | "skipped" | "exhaustive"
  > => ({
    text: options.text,
    rows: [],
    pendingSources: options.sources.map((source) => source.source),
    skipped: [],
    exhaustive: false,
  });
  let latestProgress = initialProgress();

  let lastSessionStatus = sessionStatus();
  let lastRetainedSig: string | null = null;
  let lastNewSessionSig: string | null = null;

  const computeUnresolved = (): string[] => {
    if (!latestProgress.exhaustive) return [];
    const rowIds = new Set(latestProgress.rows.map((row) => row.id));
    return currentSelectedIds.filter((id) => !rowIds.has(id));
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
    let note: string | null = null;
    if (advanceAnnouncement) {
      const status = sessionStatus();
      const currentSig =
        composed.retainedItems.length > 0
          ? retainedSignature(composed.retainedItems)
          : null;
      const currentNewSessionSig = newSessionSignature(currentNewSession);
      if (currentSig !== null) {
        if (
          currentSig !== lastRetainedSig ||
          currentNewSessionSig !== lastNewSessionSig
        ) {
          note = buildRetainedNote(composed.retainedItems, currentNewSession);
        }
      } else if (status === "retained") {
        if (lastRetainedSig !== null || lastSessionStatus === "unknown") {
          note = "No current results match unloaded items still in context.";
        }
      } else if (status !== lastSessionStatus) {
        note =
          status === "clear"
            ? CLEARED_ANNOUNCEMENT
            : "The context status of previously unloaded items is unknown.";
      }
      lastSessionStatus = status;
      lastRetainedSig = currentSig;
      lastNewSessionSig = currentNewSessionSig;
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

  const updateRetained = (
    snapshot: RetainedSearchSnapshot,
    observations: readonly ItemInSession[] = [],
  ): RetainedProgressSnapshot => {
    for (const item of observations) {
      if (
        item.loaded === true ||
        item.inContext === false ||
        (item.kind === "tool" && item.definitionInContext === false)
      ) {
        outstanding.delete(retainedIdentity(item));
      }
    }
    for (const item of snapshot.staying)
      outstanding.add(retainedIdentity(item));
    currentRetained = snapshot;
    return emit();
  };

  return {
    start() {
      const run = ++latestRun;
      latestProgress = initialProgress();
      return searchWithProgress({
        text: options.text,
        sources: options.sources,
        input: options.input,
        timeLimitMs: options.timeLimitMs,
        rowFromResult: options.rowFromResult,
        ...(options.startTimer === undefined
          ? {}
          : { startTimer: options.startTimer }),
        onUpdate(progress) {
          if (run !== latestRun) return;
          latestProgress = progress;
          if (options.onUpdate !== undefined) emit();
        },
      }).then((finalProgress) => {
        if (run !== latestRun) return buildSnapshot(false);
        latestProgress = finalProgress;
        return buildSnapshot(true);
      });
    },
    snapshot() {
      return buildSnapshot(false);
    },
    updateObservations(observations) {
      return updateRetained(
        { staying: findRetained(observations) },
        observations,
      );
    },
    updateRetainedSnapshot(retainedSnapshot) {
      return updateRetained(cloneRetainedSnapshot(retainedSnapshot));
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
