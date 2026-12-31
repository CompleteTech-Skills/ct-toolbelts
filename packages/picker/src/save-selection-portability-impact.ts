/** Read-only portability impact of the current save-question tool selection. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SaveSelectionLocalServer = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly toolCount: number;
  readonly explanation: string;
};

export type SaveSelectionPortabilityImpact = {
  readonly selectedToolCount: number;
  readonly addresslessServerCount: number;
  readonly addresslessServers: readonly SaveSelectionLocalServer[];
  readonly hasAddresslessTools: boolean;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function selectedRefs(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): Set<string> {
  const known = new Set(question.items.map((entry) => refKey(entry.ref)));
  const refs =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);
  return new Set(
    refs
      .filter(
        (ref) =>
          ref && typeof ref.kind === "string" && typeof ref.id === "string",
      )
      .map(refKey)
      .filter((key) => known.has(key)),
  );
}

/**
 * Derive the current portability impact from the save question and selection.
 * Only selected addressless tools are included. The question and selection are
 * never changed; omitting `selected` uses the question's checked defaults.
 */
export function summarizeSaveSelectionPortabilityImpact(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveSelectionPortabilityImpact {
  const selectedKeys = selectedRefs(question, selected);
  const servers = new Map<string, string[]>();
  let selectedToolCount = 0;

  for (const entry of question.items) {
    if (!selectedKeys.has(refKey(entry.ref)) || entry.item.kind !== "tool") {
      continue;
    }
    selectedToolCount += entry.item.tools.length;
    if (entry.item.package !== undefined || entry.item.url !== undefined) {
      continue;
    }
    const tools = servers.get(entry.item.server) ?? [];
    tools.push(...entry.item.tools.map((tool) => tool.name));
    servers.set(entry.item.server, tools);
  }

  const addresslessServers = [...servers].map(([server, tools]) =>
    Object.freeze({
      server,
      tools: Object.freeze([...tools]),
      toolCount: tools.length,
      explanation: `A recipient may need the ${server} server already configured because this belt has no address for it.`,
    }),
  );

  return Object.freeze({
    selectedToolCount,
    addresslessServerCount: addresslessServers.length,
    addresslessServers: Object.freeze(addresslessServers),
    hasAddresslessTools: addresslessServers.length > 0,
  });
}

/** Render a read-only summary of addressless servers required by selected tools. */
export function saveSelectionPortabilityImpact(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement {
  const impact = summarizeSaveSelectionPortabilityImpact(question, selected);
  const children: ViewNode[] = [el("h3", {}, "Portability impact")];
  if (!impact.hasAddresslessTools) {
    children.push(
      el(
        "p",
        {},
        "The selected tools do not require any addressless local servers.",
      ),
      el("p", {}, "You can still save this selection locally."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${impact.addresslessServerCount} addressless local ${impact.addresslessServerCount === 1 ? "server is" : "servers are"} selected. A recipient may need the listed server already configured. You can still save this selection locally.`,
      ),
      el(
        "ul",
        {},
        ...impact.addresslessServers.map((group) =>
          el(
            "li",
            {},
            `${group.server}: ${group.tools.join(", ")}`,
            el("p", {}, group.explanation),
          ),
        ),
      ),
    );
  }
  return el("section", { "aria-label": "Portability impact" }, ...children);
}
