import type { OtherItemsKindSummary } from "./other-items-kind-summary.ts";
import {
  summarizeOtherItems,
  type OtherItemsReport,
  type OtherItemsSummary,
} from "./other-items.ts";
import { el, type ViewElement } from "./picker-view.ts";

/** Use the picker's already filtered report, preserving repeated occurrences. */
export function summarizeOtherItemsSizeBands(
  filtered: OtherItemsReport,
): OtherItemsKindSummary {
  if (!filtered.supported) return filtered;

  const { items } = filtered;
  return {
    supported: true,
    tools: summarizeOtherItems(items.filter((item) => item.kind === "tool")),
    skills: summarizeOtherItems(items.filter((item) => item.kind === "skill")),
    total: summarizeOtherItems(items),
  };
}

function sizeLine(
  label: "Tools" | "Skills",
  { count, knownTokens, unknownSizes }: OtherItemsSummary,
): string {
  if (count === 0) return `${label} — none reported`;

  const items = `${label} — ${count} ${count === 1 ? "item" : "items"}`;
  const unknown = `${unknownSizes} unknown ${unknownSizes === 1 ? "size" : "sizes"}`;
  if (unknownSizes === count) return `${items}, ${unknown}`;

  const estimate = `${knownTokens} estimated ${knownTokens === 1 ? "token" : "tokens"}`;
  return `${items}, ${estimate}${unknownSizes ? " plus " : ", "}${unknown}`;
}

export function otherItemsSizeBandsSection(
  bands: OtherItemsKindSummary,
): ViewElement {
  const heading = "Context used by items outside Tool Belts";
  return el(
    "section",
    { "aria-label": heading },
    el("h2", {}, heading),
    ...(bands.supported
      ? [
          el("p", {}, sizeLine("Tools", bands.tools)),
          el("p", {}, sizeLine("Skills", bands.skills)),
        ]
      : [el("p", {}, `Breakdown unavailable (${bands.reason})`)]),
  );
}
