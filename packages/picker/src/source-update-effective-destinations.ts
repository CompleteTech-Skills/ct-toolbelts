import type {
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

function renderEntry(entry: SourceEntry): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ") — ",
    el("code", {}, entry.baseUrl),
  );
}

function renderReplacement(
  active: SourceEntry,
  proposed: SourceEntry,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, proposed.name),
    " (",
    el("code", {}, proposed.id),
    ") — current: ",
    el("code", {}, active.baseUrl),
    "; proposed: ",
    el("code", {}, proposed.baseUrl),
    ". The current destination remains in use until approval.",
  );
}

/** Show the destinations implied by a source state without changing it. */
export function sourceUpdateEffectiveDestinationsView(
  state: SourceState,
): PickerView {
  const waitingById = new Map(state.waiting.map((entry) => [entry.id, entry]));
  const enabled = state.list.sources.filter((entry) => entry.enabled);
  const disabled = state.list.sources.filter((entry) => !entry.enabled);
  const replacements: ViewNode[] = [];
  const additions: ViewNode[] = [];

  for (const proposed of state.waiting) {
    const active = state.list.sources.find((entry) => entry.id === proposed.id);
    if (active) replacements.push(renderReplacement(active, proposed));
    else additions.push(renderEntry(proposed));
  }

  const sections: ViewNode[] = [
    el(
      "section",
      {},
      el("h2", {}, "Active search destinations"),
      el(
        "p",
        {},
        `These ${enabled.length === 1 ? "destination is" : "destinations are"} searched while the update is unanswered.`,
      ),
      el("ul", {}, ...enabled.map(renderEntry)),
    ),
    el(
      "section",
      {},
      el("h2", {}, "Disabled sources"),
      disabled.length
        ? el("ul", {}, ...disabled.map(renderEntry))
        : el("p", {}, "None."),
    ),
  ];

  if (replacements.length > 0) {
    sections.push(
      el(
        "section",
        {},
        el("h2", {}, "Proposed replacements"),
        el("ul", {}, ...replacements),
      ),
    );
  }
  if (additions.length > 0) {
    sections.push(
      el(
        "section",
        {},
        el("h2", {}, "Proposed additions"),
        el("p", {}, "These destinations are not searched unless approved."),
        el("ul", {}, ...additions),
      ),
    );
  }

  const pendingCount = replacements.length + additions.length;
  return {
    title: "Effective source destinations",
    body: [
      el("p", {}, `Source list revision ${state.list.revision}.`),
      ...sections,
    ],
    announcement: `Effective source destinations: ${enabled.length} active, ${disabled.length} disabled, ${replacements.length} proposed replacements, ${additions.length} proposed additions${pendingCount ? "; proposed destinations are not active until approved" : ""}.`,
  };
}
