import type { PinnedResult } from "../../server/src/pinned-load.ts";
import type { LoadedItem } from "../../server/src/session-state.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type PinnedNotLoadedStatus = PinnedResult["notLoaded"][number]["status"];

export type PinnedStartupMember = {
  readonly identity: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly label: string;
  readonly sharedByBelts: readonly string[];
};

export type PinnedStartupLoadedBelt = {
  readonly belt: string;
  readonly members: readonly PinnedStartupMember[];
};

export type PinnedStartupNotLoadedBelt = {
  readonly belt: string;
  readonly status: PinnedNotLoadedStatus;
  readonly statusLabel: string;
  readonly reason: string;
};

export type PinnedStartupSummary = {
  readonly loadedBeltCount: number;
  readonly notLoadedBeltCount: number;
  readonly distinctLoadedItemCount: number;
  readonly loaded: readonly PinnedStartupLoadedBelt[];
  readonly notLoaded: readonly PinnedStartupNotLoadedBelt[];
};

const HEADING_ID = "pinned-startup-review-heading";

function statusLabel(status: PinnedNotLoadedStatus): string {
  switch (status) {
    case "waiting":
      return "Waiting";
    case "refused":
      return "Refused";
    case "failed":
      return "Failed";
    case "timed-out":
      return "Timed out";
  }
}

function itemIdentity(item: LoadedItem): string {
  return item.kind === "skill"
    ? `skill:${item.name}`
    : `tool:${item.server}/${item.name}`;
}

function itemLabel(item: LoadedItem): string {
  return item.kind === "skill"
    ? `skill: ${item.name}`
    : `tool: ${item.server}/${item.name}`;
}

function plural(count: number, singular: string): string {
  return count === 1 ? singular : `${singular}s`;
}

function summaryText(summary: PinnedStartupSummary): string {
  if (summary.loadedBeltCount === 0 && summary.notLoadedBeltCount === 0) {
    return "No pinned belts were loaded when this session started.";
  }
  return `${summary.loadedBeltCount} ${plural(summary.loadedBeltCount, "belt")} loaded (${summary.distinctLoadedItemCount} distinct ${plural(summary.distinctLoadedItemCount, "item")}). ${summary.notLoadedBeltCount} not loaded.`;
}

export function summarizePinnedStartup(
  result: PinnedResult,
): PinnedStartupSummary {
  const beltsByIdentity = new Map<string, string[]>();
  const beltSetsByIdentity = new Map<string, Set<string>>();

  const rawLoaded = result.loaded.map((entry) => {
    const seenInBelt = new Set<string>();
    const items: Array<{
      identity: string;
      kind: "skill" | "tool";
      name: string;
      server: string | null;
      label: string;
    }> = [];
    for (const item of entry.items) {
      const identity = itemIdentity(item);
      if (seenInBelt.has(identity)) continue;
      seenInBelt.add(identity);

      let beltList = beltsByIdentity.get(identity);
      let beltSet = beltSetsByIdentity.get(identity);
      if (!beltList || !beltSet) {
        beltList = [];
        beltSet = new Set<string>();
        beltsByIdentity.set(identity, beltList);
        beltSetsByIdentity.set(identity, beltSet);
      }
      if (!beltSet.has(entry.belt)) {
        beltSet.add(entry.belt);
        beltList.push(entry.belt);
      }

      items.push({
        identity,
        kind: item.kind,
        name: item.name,
        server: item.kind === "tool" ? item.server : null,
        label: itemLabel(item),
      });
    }
    return { belt: entry.belt, items };
  });

  const loaded: PinnedStartupLoadedBelt[] = rawLoaded.map((entry) => ({
    belt: entry.belt,
    members: entry.items.map((item) => ({
      ...item,
      sharedByBelts: [...(beltsByIdentity.get(item.identity) ?? [])],
    })),
  }));

  const notLoaded: PinnedStartupNotLoadedBelt[] = result.notLoaded.map(
    (entry) => ({
      belt: entry.belt,
      status: entry.status,
      statusLabel: statusLabel(entry.status),
      reason: entry.reason.trim() === "" ? "No reason supplied." : entry.reason,
    }),
  );

  return {
    loadedBeltCount: loaded.length,
    notLoadedBeltCount: notLoaded.length,
    distinctLoadedItemCount: beltsByIdentity.size,
    loaded,
    notLoaded,
  };
}

function renderMember(belt: string, member: PinnedStartupMember): ViewElement {
  const otherBelts = member.sharedByBelts.filter((name) => name !== belt);
  const children: ViewNode[] = [member.label];
  if (otherBelts.length > 0) {
    children.push(` (shared with ${otherBelts.join(", ")})`);
  }
  return el("li", {}, ...children);
}

export function pinnedStartupReviewSection(result: PinnedResult): ViewElement {
  const summary = summarizePinnedStartup(result);
  const children: ViewNode[] = [
    el("h2", { id: HEADING_ID }, "Pinned belts at startup"),
    el("p", {}, summaryText(summary)),
  ];

  if (summary.loadedBeltCount === 0 && summary.notLoadedBeltCount === 0) {
    return el("section", { "aria-labelledby": HEADING_ID }, ...children);
  }

  const loadedContent: ViewNode[] = [el("h3", {}, "Loaded belts")];
  if (summary.loaded.length === 0) {
    loadedContent.push(el("p", {}, "No pinned belts loaded."));
  } else {
    loadedContent.push(
      el(
        "ul",
        {},
        ...summary.loaded.map((entry) => {
          const memberCount = entry.members.length;
          const heading = el(
            "p",
            {},
            el("strong", {}, entry.belt),
            ` (${memberCount} ${plural(memberCount, "item")})`,
          );
          if (memberCount === 0) {
            return el("li", {}, heading, el("p", {}, "No members reported."));
          }
          return el(
            "li",
            {},
            heading,
            el(
              "ul",
              {},
              ...entry.members.map((member) =>
                renderMember(entry.belt, member),
              ),
            ),
          );
        }),
      ),
    );
  }
  children.push(...loadedContent);

  if (summary.notLoaded.length > 0) {
    children.push(
      el("h3", {}, "Not loaded belts"),
      el(
        "ul",
        {},
        ...summary.notLoaded.map((entry) =>
          el(
            "li",
            {},
            el("strong", {}, entry.belt),
            ` — ${entry.statusLabel}: ${entry.reason}`,
          ),
        ),
      ),
    );
  }

  return el("section", { "aria-labelledby": HEADING_ID }, ...children);
}

export function pinnedStartupReviewView(result: PinnedResult): PickerView {
  const summary = summarizePinnedStartup(result);
  const announcement =
    summary.loadedBeltCount === 0 && summary.notLoadedBeltCount === 0
      ? "No pinned belts at startup."
      : summaryText(summary);
  return {
    title: "Pinned belts at startup",
    body: [pinnedStartupReviewSection(result)],
    announcement,
  };
}
