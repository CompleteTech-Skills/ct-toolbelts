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
  cloneProgressRow,
  progressSearchState,
  searchWithProgress,
  withUncheckedWarning,
  type SearchProgressSnapshot,
} from "./search-progress-selection.ts";
import { searchView, type ResultRow } from "./search-view.ts";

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

function isUsageIdMap(
  mapping: ResultToUsageIds,
): mapping is ReadonlyMap<string, string> {
  return mapping instanceof Map;
}

function cloneMapping(mapping: ResultToUsageIds): Map<string, string> {
  if (isUsageIdMap(mapping)) return new Map(mapping);

  // Badge lookup accepts every own string key, even non-enumerable IDs.
  const copy = new Map<string, string>();
  for (const key of Object.getOwnPropertyNames(mapping)) {
    copy.set(key, mapping[key]);
  }
  return copy;
}

function cloneRetainedSnapshot(
  snapshot: RetainedSearchSnapshot,
): RetainedSearchSnapshot {
  const staying = snapshot.staying.map(({ id, kind, name, tokens }) => ({
    id,
    kind,
    name,
    tokens,
  }));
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

function announcementItems(
  rows: readonly ResultRow[],
  matched: readonly RetainedSearchBadge[],
): RetainedItem[] {
  if (matched.length === 0) return [];
  // Count aliases as one identity, but include unmarked namesakes when
  // deciding whether a listener needs a result number.
  const badges = new Map(matched.map((badge) => [badge.index, badge]));
  const first = new Map<string, RetainedSearchBadge>();
  const identities = new Map<string, Set<string | undefined>>();
  rows.forEach((row, index) => {
    const badge = badges.get(index);
    if (badge && !first.has(badge.usageId)) first.set(badge.usageId, badge);
    const label = `${row.kind} ${row.name}`;
    const ids = identities.get(label) ?? new Set<string | undefined>();
    ids.add(badge?.usageId);
    identities.set(label, ids);
  });
  return [...first.values()].map(({ index, item }) => {
    // One name can sound like several entries in the comma-separated list.
    if (/,\s+(?:skill|tool)\s/i.test(item.name)) {
      return {
        ...item,
        name: `${JSON.stringify(item.name)} (result ${index + 1})`,
      };
    }
    const ids = identities.get(`${item.kind} ${item.name}`);
    // A literal suffix can sound like another row's generated label. Compare
    // positions even after a badge moves, since aliases can change the name.
    const suffix = / \(result ([1-9]\d*)\)$/.exec(item.name);
    const namedIndex = suffix ? Number(suffix[1]) - 1 : index;
    const pointsElsewhere =
      namedIndex !== index && rows[namedIndex]?.kind === item.kind;
    if (ids?.size === 1 && ids.has(item.id) && !pointsElsewhere) return item;
    return { ...item, name: `${item.name} (result ${index + 1})` };
  });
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
  // A pick may precede its row. Bind its kind on first resolution and keep
  // it through restarts until the caller removes the pick.
  let selectedKinds = new Map<string, "skill" | "tool" | undefined>(
    options.selectedIds?.map((id) => [id, undefined]),
  );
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
    | "text"
    | "rows"
    | "pendingSources"
    | "skipped"
    | "respondingSources"
    | "exhaustive"
  > => ({
    text: options.text,
    rows: [],
    pendingSources: options.sources.map((source) => source.source),
    skipped: [],
    respondingSources: 0,
    exhaustive: false,
  });
  let latestProgress = initialProgress();

  let lastSessionStatus = sessionStatus();
  let lastRetainedSig: string | null = null;
  let lastNewSessionSig: string | null = null;

  const rememberSelectedKinds = () => {
    for (const { id, kind } of latestProgress.rows) {
      if (
        kind !== "belt" &&
        selectedKinds.has(id) &&
        selectedKinds.get(id) === undefined
      ) {
        selectedKinds.set(id, kind);
      }
    }
  };

  const buildSnapshot = (
    advanceAnnouncement: boolean,
  ): RetainedProgressSnapshot => {
    const selectedIds = [...selectedKinds.keys()];
    const {
      state: searchState,
      unresolvedSelectionIds,
      uncheckedCount,
    } = progressSearchState({ ...latestProgress, selectedIds }, selectedKinds);
    const composed = composeRetainedSearchView({
      searchState,
      retainedSnapshot: currentRetained,
      resultToUsageIds,
      newSession: currentNewSession,
    });

    let note: string | null = null;
    if (advanceAnnouncement) {
      const status = sessionStatus();
      const spoken = announcementItems(latestProgress.rows, composed.matched);
      const currentSig = spoken.length > 0 ? retainedSignature(spoken) : null;
      const currentNewSessionSig = newSessionSignature(currentNewSession);
      if (currentSig !== null) {
        if (
          currentSig !== lastRetainedSig ||
          currentNewSessionSig !== lastNewSessionSig
        ) {
          note = buildRetainedNote(spoken, currentNewSession);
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

    // Keep the decorated body, but only announce changes to retained items.
    const view = withUncheckedWarning(
      { ...composed.view, announcement: searchView(searchState).announcement },
      latestProgress.skipped,
      uncheckedCount,
    );

    return {
      text: latestProgress.text,
      rows: latestProgress.rows.map(cloneProgressRow),
      pendingSources: [...latestProgress.pendingSources],
      skipped: latestProgress.skipped.map((entry) => ({ ...entry })),
      selectedIds,
      unresolvedSelectionIds,
      matched: composed.matched,
      retainedItems: composed.retainedItems,
      newSession: cloneNewSession(currentNewSession),
      view: {
        ...view,
        announcement: joinAnnouncements(view.announcement, note),
      },
      retainedAnnouncement: note,
    };
  };

  const emit = (): RetainedProgressSnapshot => {
    const next = buildSnapshot(true);
    options.onUpdate?.(structuredClone(next));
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
          rememberSelectedKinds();
          options.onUpdate?.(buildSnapshot(true));
        },
      }).then((finalProgress) => {
        if (run !== latestRun) return buildSnapshot(false);
        latestProgress = finalProgress;
        rememberSelectedKinds();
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
      selectedKinds = new Map(
        selectedIds.map((id) => [id, selectedKinds.get(id)]),
      );
      rememberSelectedKinds();
      return emit();
    },
  };
}
