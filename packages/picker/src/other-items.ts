import { el, type ViewElement } from "./picker-view.ts";

export type OtherItem = {
  kind: "skill" | "tool";
  name: string;
  tokens: number | null;
};

export type OtherItemsReport =
  | { supported: true; items: readonly OtherItem[] }
  | { supported: false; reason: string };

export type OtherItemsSummary = {
  count: number;
  knownTokens: number;
  unknownSizes: number;
};

const SECTION_HEADING = "Not loaded by Tool Belts";
const CONTEXT_NOTE =
  "These use context too. They do not change the load score, and Tool Belts cannot unload them.";

function assertValidTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

function compareItems(a: OtherItem, b: OtherItem): number {
  if (a.tokens === null && b.tokens !== null) return 1;
  if (a.tokens !== null && b.tokens === null) return -1;
  if (a.tokens !== null && b.tokens !== null && a.tokens !== b.tokens) {
    return b.tokens - a.tokens;
  }
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  if (a.kind < b.kind) return -1;
  if (a.kind > b.kind) return 1;
  return 0;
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

export function withoutLoaded(
  report: OtherItemsReport,
  loadedByToolBelts: readonly { kind: "skill" | "tool"; name: string }[],
): OtherItemsReport {
  if (!report.supported) return report;

  const loadedSkills = new Set<string>();
  const loadedTools = new Set<string>();
  for (const item of loadedByToolBelts) {
    if (item.kind === "skill") loadedSkills.add(item.name);
    else loadedTools.add(item.name);
  }

  const items: OtherItem[] = [];
  for (const item of report.items) {
    assertValidTokens(item.tokens);
    const loadedSet = item.kind === "skill" ? loadedSkills : loadedTools;
    if (!loadedSet.has(item.name)) {
      items.push(item);
    }
  }
  return { supported: true, items };
}

export function summarizeOtherItems(
  items: readonly OtherItem[],
): OtherItemsSummary {
  let knownTokens = 0;
  let unknownSizes = 0;
  for (const item of items) {
    assertValidTokens(item.tokens);
    if (item.tokens === null) unknownSizes += 1;
    else knownTokens += item.tokens;
  }
  return { count: items.length, knownTokens, unknownSizes };
}

export function otherItemsSection(report: OtherItemsReport): ViewElement {
  if (!report.supported) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, `This agent does not report them: ${report.reason}`),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  if (report.items.length === 0) {
    return el(
      "section",
      {},
      el("h2", {}, SECTION_HEADING),
      el("p", {}, "None reported"),
      el("p", {}, CONTEXT_NOTE),
    );
  }

  const summary = summarizeOtherItems(report.items);
  const sorted = [...report.items].sort(compareItems);

  return el(
    "section",
    {},
    el("h2", {}, SECTION_HEADING),
    el("p", {}, formatSummaryLine(summary)),
    el("ul", {}, ...sorted.map((item) => el("li", {}, formatItem(item)))),
    el("p", {}, CONTEXT_NOTE),
  );
}
