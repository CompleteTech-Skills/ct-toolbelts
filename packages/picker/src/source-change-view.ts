import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { sourceReviewView } from "./source-review-actions.ts";
import { activeEnabledLabel, enabledLabel } from "./source-entry-labels.ts";

export type SourceChangeViewInput = {
  state: SourceState;
  notices: readonly SourceNotice[];
  optIns?: ReadonlySet<string>;
};

export type ChangedSourceComparison = {
  active: SourceEntry;
  proposed: SourceEntry;
  addressChanged: boolean;
  connectorChanged: boolean;
  enabledChanged: boolean;
  saveResultsChanged: boolean;
  dailyLimitChanged: boolean;
};

export type SourceChangeSummary = {
  revision: number;
  newSources: SourceEntry[];
  changedSources: ChangedSourceComparison[];
  unchangedSources: SourceEntry[];
};

type NewSourceItem =
  | { kind: "waiting"; entry: SourceEntry; notice?: SourceNotice }
  | { kind: "notice"; notice: SourceNotice };

type ChangedSourceItem =
  | {
      kind: "waiting";
      active: SourceEntry;
      proposed: SourceEntry;
      notice?: SourceNotice;
    }
  | { kind: "notice"; notice: SourceNotice };

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatSaveResults(saveResults: boolean): string {
  return saveResults ? "Allowed" : "Not allowed";
}

function formatDailyLimit(dailyLimit: number | undefined): string {
  return dailyLimit === undefined ? "No limit" : `${dailyLimit} per day`;
}

function renderNewSource(
  item: NewSourceItem,
  optIns: ReadonlySet<string>,
): ViewNode {
  if (item.kind === "notice") {
    return el(
      "li",
      {},
      ...(item.notice.id !== undefined
        ? [el("strong", {}, item.notice.id), ": "]
        : []),
      item.notice.message,
    );
  }

  const { entry } = item;
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ")",
    el(
      "dl",
      {},
      el("dt", {}, "Proposed address"),
      el("dd", {}, el("code", {}, entry.baseUrl)),
      el("dt", {}, "Connector"),
      el("dd", {}, el("code", {}, entry.connector)),
      el("dt", {}, "Proposed enabled state"),
      el("dd", {}, enabledLabel(entry, optIns)),
      el("dt", {}, "Proposed save results"),
      el("dd", {}, formatSaveResults(entry.saveResults)),
      el("dt", {}, "Proposed daily limit"),
      el("dd", {}, formatDailyLimit(entry.dailyLimit)),
      el("dt", {}, "Status"),
      el("dd", {}, "Waiting for approval. This source is not active yet."),
    ),
  );
}

function renderChangedSource(
  item: ChangedSourceItem,
  optIns: ReadonlySet<string>,
): ViewNode {
  if (item.kind === "notice") {
    return el(
      "li",
      {},
      ...(item.notice.id !== undefined
        ? [el("strong", {}, item.notice.id), ": "]
        : []),
      item.notice.message,
    );
  }

  const { active, proposed } = item;
  const connectorChanged = active.connector !== proposed.connector;
  const details: ViewNode[] = [
    el("dt", {}, "Current active address"),
    el("dd", {}, el("code", {}, active.baseUrl)),
    el("dt", {}, "Proposed address"),
    el("dd", {}, el("code", {}, proposed.baseUrl)),
  ];
  if (connectorChanged) {
    details.push(
      el("dt", {}, "Current active connector"),
      el("dd", {}, el("code", {}, active.connector)),
      el("dt", {}, "Proposed connector"),
      el("dd", {}, el("code", {}, proposed.connector)),
    );
  }
  details.push(
    el("dt", {}, "Current active enabled state"),
    el("dd", {}, activeEnabledLabel(active)),
    el("dt", {}, "Proposed enabled state"),
    el("dd", {}, enabledLabel(proposed, optIns)),
    el("dt", {}, "Current active save results"),
    el("dd", {}, formatSaveResults(active.saveResults)),
    el("dt", {}, "Proposed save results"),
    el("dd", {}, formatSaveResults(proposed.saveResults)),
    el("dt", {}, "Current active daily limit"),
    el("dd", {}, formatDailyLimit(active.dailyLimit)),
    el("dt", {}, "Proposed daily limit"),
    el("dd", {}, formatDailyLimit(proposed.dailyLimit)),
    el("dt", {}, "Status"),
    el(
      "dd",
      {},
      "Waiting for approval. The current active source remains in use.",
    ),
  );

  return el(
    "li",
    {},
    el("strong", {}, proposed.name),
    " (",
    el("code", {}, proposed.id),
    ")",
    el("dl", {}, ...details),
  );
}

function renderRemovedSource(notice: SourceNotice): ViewNode {
  return el(
    "li",
    {},
    ...(notice.id !== undefined ? [el("code", {}, notice.id), ": "] : []),
    notice.message,
  );
}

export function sourceChangeView(input: SourceChangeViewInput): PickerView {
  const { state, notices, optIns = new Set<string>() } = input;
  const activeById = new Map<string, SourceEntry>(
    state.list.sources.map((source) => [source.id, source]),
  );

  const updateFailures: SourceNotice[] = [];
  const saveFailures: SourceNotice[] = [];
  const removedNotices: SourceNotice[] = [];
  const newNoticesById = new Map<string, SourceNotice>();
  const changedNoticesById = new Map<string, SourceNotice>();
  const extraNewNotices: SourceNotice[] = [];
  const extraChangedNotices: SourceNotice[] = [];

  for (const notice of notices) {
    switch (notice.kind) {
      case "update-failed":
        updateFailures.push(notice);
        break;
      case "save-failed":
        saveFailures.push(notice);
        break;
      case "removed":
        removedNotices.push(notice);
        break;
      case "new-source":
        if (notice.id !== undefined) newNoticesById.set(notice.id, notice);
        else extraNewNotices.push(notice);
        break;
      case "address-changed":
        if (notice.id !== undefined) changedNoticesById.set(notice.id, notice);
        else extraChangedNotices.push(notice);
        break;
    }
  }

  const newItems: NewSourceItem[] = [];
  const changedItems: ChangedSourceItem[] = [];
  const handledNewIds = new Set<string>();
  const handledChangedIds = new Set<string>();

  for (const entry of state.waiting) {
    const active = activeById.get(entry.id);
    if (active === undefined) {
      const notice = newNoticesById.get(entry.id);
      if (notice !== undefined) handledNewIds.add(entry.id);
      newItems.push({ kind: "waiting", entry, notice });
    } else {
      const notice = changedNoticesById.get(entry.id);
      if (notice !== undefined) handledChangedIds.add(entry.id);
      changedItems.push({ kind: "waiting", active, proposed: entry, notice });
    }
  }

  for (const [id, notice] of newNoticesById) {
    if (!handledNewIds.has(id)) newItems.push({ kind: "notice", notice });
  }
  for (const notice of extraNewNotices) {
    newItems.push({ kind: "notice", notice });
  }

  for (const [id, notice] of changedNoticesById) {
    if (!handledChangedIds.has(id)) {
      changedItems.push({ kind: "notice", notice });
    }
  }
  for (const notice of extraChangedNotices) {
    changedItems.push({ kind: "notice", notice });
  }

  const revisionLine = `Revision ${state.list.revision} has ${countPhrase(state.list.sources.length, "active source", "active sources")}.`;

  if (
    updateFailures.length === 0 &&
    saveFailures.length === 0 &&
    newItems.length === 0 &&
    changedItems.length === 0 &&
    removedNotices.length === 0
  ) {
    return {
      title: "Source list changes",
      body: [
        el("p", {}, "No source changes or pending updates."),
        el("p", {}, revisionLine),
      ],
      announcement: null,
    };
  }

  const body: ViewNode[] = [el("p", {}, revisionLine)];

  if (updateFailures.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Update failed"),
        el(
          "p",
          {},
          "The source list was not refreshed. The previous copy remains in use.",
        ),
        el(
          "ul",
          {},
          ...updateFailures.map((notice) => el("li", {}, notice.message)),
        ),
      ),
    );
  }

  if (saveFailures.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Could not save source list"),
        el(
          "p",
          {},
          "The updated source list was not saved to storage. The current in-memory list and any pending changes remain usable for this session only.",
        ),
        el(
          "ul",
          {},
          ...saveFailures.map((notice) => el("li", {}, notice.message)),
        ),
      ),
    );
  }

  if (newItems.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "New sources waiting for approval"),
        el("ul", {}, ...newItems.map((item) => renderNewSource(item, optIns))),
      ),
    );
  }

  if (changedItems.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Address or connector changes waiting for approval"),
        el(
          "ul",
          {},
          ...changedItems.map((item) => renderChangedSource(item, optIns)),
        ),
      ),
    );
  }

  if (removedNotices.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Removed sources"),
        el("ul", {}, ...removedNotices.map(renderRemovedSource)),
      ),
    );
  }

  const parts: string[] = [];
  if (updateFailures.length > 0) {
    parts.push(
      countPhrase(updateFailures.length, "update failed", "update failures"),
    );
  }
  if (saveFailures.length > 0) {
    parts.push(
      countPhrase(saveFailures.length, "save failed", "save failures"),
    );
  }
  if (newItems.length > 0) {
    parts.push(countPhrase(newItems.length, "new source", "new sources"));
  }
  if (changedItems.length > 0) {
    parts.push(
      countPhrase(
        changedItems.length,
        "address or connector change",
        "address or connector changes",
      ),
    );
  }
  if (removedNotices.length > 0) {
    parts.push(
      countPhrase(removedNotices.length, "removed source", "removed sources"),
    );
  }

  return {
    title: "Source list changes",
    body,
    announcement: `Source list changes: ${parts.join(", ")}.`,
  };
}

/**
 * Derive a read-only comparison summary of new, changed, and unchanged active
 * sources from the supplied SourceState without mutating it.
 */
export function summarizeSourceChanges(
  state: SourceState,
): SourceChangeSummary {
  const activeById = new Map<string, SourceEntry>(
    state.list.sources.map((source) => [source.id, source]),
  );
  const waitingIds = new Set<string>();
  const newSources: SourceEntry[] = [];
  const changedSources: ChangedSourceComparison[] = [];

  for (const proposed of state.waiting) {
    waitingIds.add(proposed.id);
    const active = activeById.get(proposed.id);
    if (active === undefined) {
      newSources.push(proposed);
    } else {
      changedSources.push({
        active,
        proposed,
        addressChanged: active.baseUrl !== proposed.baseUrl,
        connectorChanged: active.connector !== proposed.connector,
        enabledChanged: active.enabled !== proposed.enabled,
        saveResultsChanged: active.saveResults !== proposed.saveResults,
        dailyLimitChanged: active.dailyLimit !== proposed.dailyLimit,
      });
    }
  }

  const unchangedSources = state.list.sources.filter(
    (source) => !waitingIds.has(source.id),
  );

  return {
    revision: state.list.revision,
    newSources,
    changedSources,
    unchangedSources,
  };
}

function changedWhatLabel(comparison: ChangedSourceComparison): string {
  if (comparison.addressChanged && comparison.connectorChanged) {
    return "Address and connector changed";
  }
  if (comparison.connectorChanged) {
    return "Connector changed";
  }
  if (comparison.addressChanged) {
    return "Address changed";
  }
  return "Source update pending";
}

function renderReviewSummarySection(
  summary: SourceChangeSummary,
  optIns: ReadonlySet<string>,
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Review summary"),
    el(
      "p",
      {},
      `Revision ${summary.revision}: ${countPhrase(summary.newSources.length, "new source", "new sources")}, ${countPhrase(summary.changedSources.length, "changed source", "changed sources")}, ${countPhrase(summary.unchangedSources.length, "unchanged active source", "unchanged active sources")}.`,
    ),
  ];

  if (summary.newSources.length === 0 && summary.changedSources.length === 0) {
    children.push(el("p", {}, "No pending source changes to review."));
  } else {
    const items: ViewNode[] = [];
    for (const entry of summary.newSources) {
      items.push(
        el(
          "li",
          {},
          "New source waiting for approval: ",
          el("strong", {}, entry.name),
          " (",
          el("code", {}, entry.id),
          "). Not active yet. Proposed settings: ",
          enabledLabel(entry, optIns),
          ", save results: ",
          formatSaveResults(entry.saveResults),
          ", daily limit: ",
          formatDailyLimit(entry.dailyLimit),
          ".",
        ),
      );
    }
    for (const comparison of summary.changedSources) {
      const { active, proposed } = comparison;
      items.push(
        el(
          "li",
          {},
          `${changedWhatLabel(comparison)}: `,
          el("strong", {}, proposed.name),
          " (",
          el("code", {}, proposed.id),
          "). Pending destination is separate from the active destination currently used. Settings already applying while review is pending: ",
          activeEnabledLabel(active),
          ", save results: ",
          formatSaveResults(active.saveResults),
          ", daily limit: ",
          formatDailyLimit(active.dailyLimit),
          ".",
        ),
      );
    }
    children.push(el("ul", {}, ...items));
  }

  if (summary.unchangedSources.length > 0) {
    const neighborNodes: ViewNode[] = [];
    for (let i = 0; i < summary.unchangedSources.length; i += 1) {
      const source = summary.unchangedSources[i];
      if (i > 0) neighborNodes.push(", ");
      neighborNodes.push(
        el("strong", {}, source.name),
        " (",
        el("code", {}, source.id),
        ")",
      );
    }
    children.push(
      el("p", {}, "Unchanged active sources: ", ...neighborNodes, "."),
    );
  }

  return el("section", { "aria-label": "Review summary" }, ...children);
}

/**
 * Compose the existing source review actions view with a read-only summary
 * showing what is new, which address or connector changed, and which settings
 * already apply while review is pending.
 */
export function sourceReviewChangeSummaryView(
  input: SourceChangeViewInput,
): PickerView {
  const reviewView = sourceReviewView(input);
  const summarySection = renderReviewSummarySection(
    summarizeSourceChanges(input.state),
    input.optIns ?? new Set<string>(),
  );

  if (input.state.waiting.length === 0) {
    return {
      title: reviewView.title,
      body: [...reviewView.body, summarySection],
      announcement: reviewView.announcement,
    };
  }

  const beforeControls = reviewView.body.slice(0, -1);
  const controlsSection = reviewView.body[reviewView.body.length - 1];
  return {
    title: reviewView.title,
    body: [...beforeControls, summarySection, controlsSection],
    announcement: reviewView.announcement,
  };
}
