import { sortBySize, type LoadedRow } from "./loaded-items.ts";
import { el, type PickerView } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
  type ItemInSession,
  type NewSessionSupport,
  type RetainedItem,
} from "./retained-items.ts";

export type RetainedRestartTradeoffView = PickerView & {
  readonly active: readonly LoadedRow[];
  readonly retained: readonly RetainedItem[];
};

/** Rebuild both groups from one snapshot. Loaded items can have no text in context. */
export function buildRetainedRestartTradeoffView({
  items,
  newSession,
}: {
  readonly items: readonly ItemInSession[];
  readonly newSession: NewSessionSupport;
}): RetainedRestartTradeoffView {
  const retained = findRetained(items);
  const active = sortBySize(
    items
      .filter((item) => item.loaded)
      .map(({ id, kind, name, tokens }) => ({ id, kind, name, tokens })),
  );

  const heading = "Active in this session";
  const note = active.length
    ? "This snapshot cannot tell you which active items would be available in a new session."
    : "No items are loaded.";
  const rows = active.map(({ kind, name, tokens }) =>
    el(
      "li",
      {},
      el("strong", {}, kind, ": ", name),
      el(
        "p",
        {},
        `Estimated size of ${tokens} ${tokens === 1 ? "token" : "tokens"}`,
      ),
    ),
  );
  const activeSection = el(
    "section",
    {},
    el("h2", {}, heading),
    el("p", {}, note),
    ...(rows.length ? [el("ol", {}, ...rows)] : []),
  );

  const section = retainedSection(retained, newSession);
  const empty = "No text from unloaded items remains in this snapshot.";
  const names = active.map(({ kind, name }) => `${kind} ${name}`).join(", ");
  const announcement = [
    names ? `${heading}: ${names}. ${note}` : note,
    retainedAnnouncement(retained) ?? empty,
  ];
  if (section && !newSession.supported) announcement.push(newSession.reason);

  return {
    title: "Before starting a new session",
    active,
    retained,
    body: [activeSection, section ?? el("p", {}, empty)],
    announcement: announcement.join(" "),
  };
}
