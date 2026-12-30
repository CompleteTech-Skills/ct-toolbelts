import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type SourceChangeViewInput = {
  state: SourceState;
  notices: readonly SourceNotice[];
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

function renderNewSource(item: NewSourceItem): ViewNode {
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
      el("dt", {}, "Status"),
      el("dd", {}, "Waiting for approval. This source is not active yet."),
    ),
  );
}

function renderChangedSource(item: ChangedSourceItem): ViewNode {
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
  const { state, notices } = input;
  const activeById = new Map<string, SourceEntry>(
    state.list.sources.map((source) => [source.id, source]),
  );

  const updateFailures: SourceNotice[] = [];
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

  if (newItems.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "New sources waiting for approval"),
        el("ul", {}, ...newItems.map(renderNewSource)),
      ),
    );
  }

  if (changedItems.length > 0) {
    body.push(
      el(
        "section",
        {},
        el("h2", {}, "Address or connector changes waiting for approval"),
        el("ul", {}, ...changedItems.map(renderChangedSource)),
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
