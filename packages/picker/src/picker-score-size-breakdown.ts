import type { BeltViewItem } from "./belt-view.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { scoreWarningText, type ScoreWarning } from "./score-warning.ts";

export type PickerScoreSizeBreakdownInput = {
  items: readonly BeltViewItem[];
  warning: ScoreWarning;
};

type ItemGroup = {
  kind: BeltViewItem["kind"];
  count: number;
  availableCount: number;
  knownSubtotal: number;
  unknownCount: number;
  unavailable: readonly BeltViewItem[];
  items: readonly BeltViewItem[];
};

function groupItems(items: readonly BeltViewItem[]): ItemGroup[] {
  return (["skill", "tool"] as const).map((kind) => {
    const members = items.filter((item) => item.kind === kind);
    const available = members.filter(
      (item) => item.unavailable === undefined || item.unavailable === "",
    );
    return {
      kind,
      count: members.length,
      availableCount: available.length,
      knownSubtotal: available.reduce(
        (sum, item) => sum + (item.tokens ?? 0),
        0,
      ),
      unknownCount: available.filter((item) => item.tokens === null).length,
      unavailable: members.filter(
        (item) => item.unavailable !== undefined && item.unavailable !== "",
      ),
      items: members,
    };
  });
}

function formatGroup(group: ItemGroup): ViewNode[] {
  if (group.count === 0) return [];
  const knownCount = group.availableCount - group.unknownCount;
  const total = `${group.kind === "skill" ? "Skills" : "Tools"}: ${group.count} ${group.count === 1 ? "item" : "items"}; ${group.availableCount} available`;
  const subtotal =
    group.unknownCount === 0
      ? `estimated token subtotal ${group.knownSubtotal}`
      : `estimated token subtotal at least ${group.knownSubtotal}; ${group.unknownCount} ${group.unknownCount === 1 ? "size is" : "sizes are"} unknown`;
  const children: ViewNode[] = [`${total}; ${subtotal}.`];
  if (
    knownCount > 0 ||
    group.unknownCount > 0 ||
    group.unavailable.length > 0
  ) {
    children.push(
      el(
        "ul",
        {},
        ...group.items.map((item) => {
          const size = item.unavailable
            ? `Unavailable: ${item.unavailable}`
            : item.tokens === null
              ? "Size unknown"
              : `about ${item.tokens} tokens (estimate)`;
          return el("li", {}, `${item.name} (id: ${item.id}) — ${size}`);
        }),
      ),
    );
  }
  return [el("li", {}, ...children)];
}

/** Explain the selected rows' size estimates alongside the authoritative preview score. */
export function pickerScoreSizeBreakdown(
  input: PickerScoreSizeBreakdownInput,
): PickerView {
  const groups = groupItems(input.items);
  const body: ViewNode[] = [
    el("h2", {}, "Selection size breakdown"),
    el(
      "p",
      {},
      `Overall load score: ${input.warning.score} (${input.warning.label}). This supplied score may include existing context beyond these items.`,
    ),
  ];
  const nonempty = groups.flatMap(formatGroup);
  body.push(
    nonempty.length === 0
      ? el("p", {}, "No selected items.")
      : el("ul", {}, ...nonempty),
  );
  const announcement = `Selection size breakdown refreshed. ${input.items.length} selected ${input.items.length === 1 ? "item" : "items"}. Overall load score ${input.warning.score}, ${input.warning.label}.`;
  return {
    title: "Selection size breakdown",
    body,
    announcement: `${announcement} ${scoreWarningText(input.warning)}`,
  };
}
