import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type SourceListRevisionActivityInput = {
  state: SourceState;
  notices: readonly SourceNotice[];
};

function status(entry: SourceEntry): string {
  return entry.enabled ? "Active" : "Disabled";
}

function sourceRow(entry: SourceEntry, label: string): ViewNode {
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
      el("dt", {}, "Address"),
      el("dd", {}, el("code", {}, entry.baseUrl)),
      el("dt", {}, "Status"),
      el("dd", {}, label),
    ),
  );
}

function updateFailureLabel(notice: SourceNotice): string {
  return /saved sources could not be read/i.test(notice.message)
    ? "Source list read failed"
    : "Source update read failed";
}

export function sourceListRevisionActivityView(
  input: SourceListRevisionActivityInput,
): PickerView {
  const { state, notices } = input;
  const enabledCount = state.list.sources.filter(
    (entry) => entry.enabled,
  ).length;
  const updateFailures = notices.filter(
    (notice) => notice.kind === "update-failed",
  );
  const saveFailures = notices.filter(
    (notice) => notice.kind === "save-failed",
  );
  const removed = notices.filter((notice) => notice.kind === "removed");
  const pendingReplacements = new Set(
    state.waiting
      .filter((entry) =>
        state.list.sources.some((active) => active.id === entry.id),
      )
      .map((entry) => entry.id),
  );
  const pendingNew = state.waiting.filter(
    (entry) => !state.list.sources.some((active) => active.id === entry.id),
  );
  const activeRows = state.list.sources.map((entry) =>
    sourceRow(
      entry,
      pendingReplacements.has(entry.id)
        ? `${status(entry)}; current entry remains active while replacement waits for review`
        : status(entry),
    ),
  );
  const waitingRows = state.waiting.map((entry) =>
    sourceRow(
      entry,
      pendingReplacements.has(entry.id)
        ? "Replacement waiting for review; not active"
        : "Waiting for review; not active",
    ),
  );

  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Retained list revision ${state.list.revision}. ${enabledCount} active ${enabledCount === 1 ? "site" : "sites"}; ${state.list.sources.length - enabledCount} disabled.`,
    ),
    el("h2", {}, "Active and disabled sites"),
    el("ul", {}, ...activeRows),
  ];

  if (waitingRows.length > 0) {
    body.push(el("h2", {}, "Waiting for review"), el("ul", {}, ...waitingRows));
  }
  if (updateFailures.length > 0) {
    body.push(
      el("h2", {}, "Update read failed"),
      el(
        "ul",
        {},
        ...updateFailures.map((notice) =>
          el("li", {}, updateFailureLabel(notice), ": ", notice.message),
        ),
      ),
    );
  }
  if (saveFailures.length > 0) {
    body.push(
      el("h2", {}, "Update save failed"),
      el(
        "ul",
        {},
        ...saveFailures.map((notice) => el("li", {}, notice.message)),
      ),
    );
  }
  if (removed.length > 0) {
    body.push(
      el("h2", {}, "Removed proposals or sites"),
      el(
        "ul",
        {},
        ...removed.map((notice) =>
          el(
            "li",
            {},
            ...(notice.id === undefined
              ? []
              : [el("code", {}, notice.id), ": "]),
            notice.message,
          ),
        ),
      ),
    );
  }

  const summary = [
    `${enabledCount} enabled ${enabledCount === 1 ? "site" : "sites"}`,
    `${state.list.sources.length - enabledCount} disabled`,
    `${pendingNew.length + pendingReplacements.size} waiting for review`,
    `${updateFailures.length} read failures`,
    `${saveFailures.length} save failures`,
    `${removed.length} removed`,
  ].filter((part) => !part.startsWith("0 "));
  return {
    title: "Source list revision activity",
    body,
    announcement: summary.length === 0 ? null : summary.join(", "),
  };
}
