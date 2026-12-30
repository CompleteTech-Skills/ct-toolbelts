import { loadedItemsView, type LoadedSnapshot } from "./loaded-items.ts";
import {
  summarizeOtherItems,
  type OtherItem,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { filterOtherItems } from "./other-usage-summary.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type { OtherItem, OtherItemsReport, OtherItemsSummary };

export type RepeatedOtherItemGroup = {
  kind: "skill" | "tool";
  name: string;
  count: number;
  knownTokens: readonly number[];
  unknownSizes: number;
  totalKnownTokens: number;
};

export type OtherItemsRepeatedNamesReport =
  | {
      supported: true;
      items: readonly OtherItem[];
      summary: OtherItemsSummary;
      repeatedGroups: readonly RepeatedOtherItemGroup[];
    }
  | {
      supported: false;
      reason: string;
    };

const SECTION_HEADING = "Not loaded by Tool Belts";
const REPEATED_HEADING = "Repeated names";
const REPEATED_NOTE =
  "Some entries share the same kind and name. Each reported entry stays counted separately; no server identity is assumed.";
const CONTEXT_NOTE =
  "These use context too. They do not change the load score, and Tool Belts cannot unload them.";

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareItems(a: OtherItem, b: OtherItem): number {
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens !== null && b.tokens !== null && a.tokens !== b.tokens) {
    return b.tokens - a.tokens;
  }
  const byName = compareCodeUnits(a.name, b.name);
  if (byName !== 0) return byName;
  return compareCodeUnits(a.kind, b.kind);
}

function compareGroups(
  a: RepeatedOtherItemGroup,
  b: RepeatedOtherItemGroup,
): number {
  const byName = compareCodeUnits(a.name, b.name);
  if (byName !== 0) return byName;
  return compareCodeUnits(a.kind, b.kind);
}

function formatSummaryLine(summary: OtherItemsSummary): string {
  const countText = summary.count === 1 ? "1 item" : `${summary.count} items`;
  if (summary.unknownSizes === summary.count) {
    return `${countText}: Size not known`;
  }
  const estimate = `about ${summary.knownTokens} tokens (estimate)`;
  if (summary.unknownSizes > 0) {
    const unknownText =
      summary.unknownSizes === 1
        ? "1 item of unknown size"
        : `${summary.unknownSizes} items of unknown size`;
    return `${countText}: ${estimate}, plus ${unknownText}`;
  }
  return `${countText}: ${estimate}`;
}

function formatItem(item: OtherItem): string {
  const size =
    item.tokens === null
      ? "Size not known"
      : `about ${item.tokens} tokens (estimate)`;
  return `${item.kind} ${item.name}: ${size}`;
}

function formatRepeatedGroup(group: RepeatedOtherItemGroup): string {
  const estimatesText =
    group.knownTokens.length === 0
      ? "no known estimates"
      : `individual known estimates: ${group.knownTokens
          .map((tokens) => `about ${tokens} tokens`)
          .join(", ")}`;
  const missingText =
    group.unknownSizes === 1
      ? "1 size missing"
      : `${group.unknownSizes} sizes missing`;
  return `${group.kind} ${group.name}: ${group.count} reported entries (${estimatesText}; ${missingText})`;
}

export function summarizeRepeatedOtherItems(
  report: OtherItemsReport,
): OtherItemsRepeatedNamesReport {
  if (!report.supported) {
    return { supported: false, reason: report.reason };
  }

  const summary = summarizeOtherItems(report.items);
  const items = [...report.items];

  const byKind: Record<"skill" | "tool", Map<string, OtherItem[]>> = {
    skill: new Map(),
    tool: new Map(),
  };

  for (const item of items) {
    const map = byKind[item.kind];
    let group = map.get(item.name);
    if (group === undefined) {
      group = [];
      map.set(item.name, group);
    }
    group.push(item);
  }

  const repeatedGroups: RepeatedOtherItemGroup[] = [];
  for (const kind of ["skill", "tool"] as const) {
    for (const [name, entries] of byKind[kind]) {
      if (entries.length < 2) continue;

      const knownTokens: number[] = [];
      let unknownSizes = 0;
      let totalKnownTokens = 0;

      for (const entry of entries) {
        if (entry.tokens === null) {
          unknownSizes += 1;
        } else {
          knownTokens.push(entry.tokens);
          totalKnownTokens += entry.tokens;
        }
      }

      knownTokens.sort((a, b) => b - a);

      repeatedGroups.push({
        kind,
        name,
        count: entries.length,
        knownTokens,
        unknownSizes,
        totalKnownTokens,
      });
    }
  }

  repeatedGroups.sort(compareGroups);

  return {
    supported: true,
    items,
    summary,
    repeatedGroups,
  };
}

export function filterRepeatedOtherItems(
  report: OtherItemsReport,
  snapshot: LoadedSnapshot,
): OtherItemsRepeatedNamesReport {
  return summarizeRepeatedOtherItems(filterOtherItems(report, snapshot));
}

export function otherItemsRepeatedNamesSection(
  report: OtherItemsReport,
): ViewElement {
  const analyzed = summarizeRepeatedOtherItems(report);
  if (!analyzed.supported) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, `This agent does not report them: ${analyzed.reason}`),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  if (analyzed.items.length === 0) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, "None reported"),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const sorted = [...analyzed.items].sort(compareItems);
  const children: ViewElement[] = [
    el("h2", {}, SECTION_HEADING),
    el("p", {}, formatSummaryLine(analyzed.summary)),
    el("ul", {}, ...sorted.map((item) => el("li", {}, formatItem(item)))),
  ];

  if (analyzed.repeatedGroups.length > 0) {
    children.push(
      el("h3", {}, REPEATED_HEADING),
      el("p", {}, REPEATED_NOTE),
      el(
        "ul",
        {},
        ...analyzed.repeatedGroups.map((group) =>
          el("li", {}, formatRepeatedGroup(group)),
        ),
      ),
    );
  }

  children.push(el("p", {}, CONTEXT_NOTE));

  return el("section", {}, ...children);
}

export function loadedItemsWithRepeatedOtherView(
  snapshot: LoadedSnapshot,
  otherReport?: OtherItemsReport,
  notice?: string,
): PickerView {
  const base = loadedItemsView(snapshot, notice);
  if (otherReport === undefined) {
    return base;
  }

  const filtered = filterOtherItems(otherReport, snapshot);
  const section = otherItemsRepeatedNamesSection(filtered);

  return {
    title: base.title,
    body: [...base.body, section],
    announcement: base.announcement,
  };
}
