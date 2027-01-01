import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type SourceReviewEnabledChangesInput = {
  readonly before: SourceState;
  readonly after: SourceState;
  readonly notices?: readonly SourceNotice[];
};

function available(entry: SourceEntry, state: SourceState): boolean {
  return entry.connector === "lobehub"
    ? (state.lobehubAvailability?.[entry.id] ?? entry.enabled)
    : entry.enabled;
}

function sourceLabel(entry: SourceEntry): ViewNode[] {
  return [el("strong", {}, entry.name), " (", el("code", {}, entry.id), ")"];
}

function transitionRow(
  before: SourceEntry,
  after: SourceEntry,
  message: string,
): ViewNode {
  return el(
    "li",
    {},
    ...sourceLabel(after),
    `: ${message}. Previously: ${before.enabled ? "enabled" : "disabled"}; now: ${after.enabled ? "enabled" : "disabled"}.`,
  );
}

function noticeRow(notice: SourceNotice): ViewNode {
  return el(
    "li",
    {},
    ...(notice.id === undefined ? [] : [el("code", {}, notice.id), ": "]),
    notice.message,
  );
}

/** Compare refresh snapshots without applying proposals or changing settings. */
export function sourceReviewEnabledChangesView(
  input: SourceReviewEnabledChangesInput,
): PickerView {
  const beforeById = new Map(
    input.before.list.sources.map((entry) => [entry.id, entry]),
  );
  const disabled: ViewNode[] = [];
  const enabled: ViewNode[] = [];
  const availableAgain: ViewNode[] = [];

  for (const after of input.after.list.sources) {
    const before = beforeById.get(after.id);
    if (!before) continue;
    if (before.enabled && !after.enabled) {
      disabled.push(transitionRow(before, after, "became disabled"));
    } else if (!before.enabled && after.enabled) {
      enabled.push(transitionRow(before, after, "became enabled"));
    }
    if (
      after.connector === "lobehub" &&
      !available(before, input.before) &&
      available(after, input.after)
    ) {
      availableAgain.push(
        el(
          "li",
          {},
          ...sourceLabel(after),
          `: available again${after.enabled ? " and enabled" : ", but still disabled locally"}.`,
        ),
      );
    }
  }

  const waiting = input.after.waiting;
  const removed = (input.notices ?? []).filter(
    (notice) => notice.kind === "removed",
  );
  const updateFailures = (input.notices ?? []).filter(
    (notice) => notice.kind === "update-failed",
  );
  const activeCount = input.after.list.sources.filter(
    (entry) => entry.enabled,
  ).length;
  const body: ViewNode[] = [
    el(
      "p",
      {},
      `Current active set after refresh: ${activeCount} ${activeCount === 1 ? "source is" : "sources are"} enabled in revision ${input.after.list.revision}.`,
    ),
  ];

  if (disabled.length)
    body.push(el("h2", {}, "Became disabled"), el("ul", {}, ...disabled));
  if (enabled.length)
    body.push(el("h2", {}, "Became enabled"), el("ul", {}, ...enabled));
  if (availableAgain.length) {
    body.push(el("h2", {}, "Available again"), el("ul", {}, ...availableAgain));
  }
  if (!disabled.length && !enabled.length && !availableAgain.length) {
    body.push(el("p", {}, "No enabled status or availability changes."));
  }
  if (waiting.length) {
    body.push(
      el("h2", {}, "Waiting proposals (not active)"),
      el(
        "ul",
        {},
        ...waiting.map((entry) =>
          el("li", {}, ...sourceLabel(entry), `: ${entry.baseUrl}`),
        ),
      ),
    );
  }
  if (removed.length) {
    body.push(
      el("h2", {}, "Removals"),
      el("ul", {}, ...removed.map(noticeRow)),
    );
  }
  if (updateFailures.length) {
    body.push(
      el("h2", {}, "Refresh failed; current active set retained"),
      el("ul", {}, ...updateFailures.map(noticeRow)),
    );
  }

  const changes = disabled.length + enabled.length + availableAgain.length;
  const announcement = [
    `${activeCount} enabled ${activeCount === 1 ? "source" : "sources"} in current set`,
    ...(changes ? [`${changes} availability or enabled status changes`] : []),
    ...(waiting.length ? [`${waiting.length} waiting proposals`] : []),
    ...(removed.length ? [`${removed.length} removals`] : []),
    ...(updateFailures.length ? ["refresh failed"] : []),
  ].join(", ");
  return { title: "Source availability changes", body, announcement };
}
