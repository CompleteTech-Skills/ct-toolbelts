/** Read-only origin review for the current save question draft. */
import type { ToolServerItem } from "../../core/src/belt-reader.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

type Selection = {
  readonly index: number;
  readonly ref: ItemRef;
  readonly tools: readonly string[];
};

type Origin = {
  readonly package?: string;
  readonly url?: string;
  readonly selections: readonly Selection[];
};

export type SaveSelectionServerOrigins = {
  readonly server: string;
  readonly hasOriginConflict: boolean;
  readonly origins: readonly Origin[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

/** Keep every selected row, including the first side of a rejected merge. */
export function summarizeSaveSelectionServerOrigins(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): readonly SaveSelectionServerOrigins[] {
  const refs =
    selected ??
    question.items.filter((row) => row.checked).map((row) => row.ref);
  const keys = new Set(refs.map(refKey));
  const servers = new Map<
    string,
    { index: number; ref: ItemRef; item: ToolServerItem }[]
  >();
  for (const [index, { ref, item }] of question.items.entries()) {
    if (item.kind !== "tool" || !keys.has(refKey(ref))) continue;
    const rows = servers.get(item.server) ?? [];
    rows.push({ index, ref, item });
    servers.set(item.server, rows);
  }

  return [...servers].map(([server, rows]) => {
    const origins = new Map<
      string,
      { package?: string; url?: string; selections: Selection[] }
    >();
    for (const { index, ref, item } of rows) {
      const key = JSON.stringify([item.package, item.url]);
      let origin = origins.get(key);
      if (!origin) {
        origin = { package: item.package, url: item.url, selections: [] };
        origins.set(key, origin);
      }
      origin.selections.push({
        index,
        ref: { kind: ref.kind, id: ref.id },
        tools: item.tools.map((tool) => tool.name),
      });
    }

    // A fingerprint mismatch at a single origin needs a different explanation.
    const hasOriginConflict =
      origins.size > 1 &&
      mergeBeltItems(
        [],
        rows.map(({ item }) => item),
      ).conflicts.length > 0;
    return { server, hasOriginConflict, origins: [...origins.values()] };
  });
}

function originView(origin: Origin): ViewNode {
  const label =
    origin.package !== undefined
      ? el("strong", {}, "Package ", el("code", {}, origin.package))
      : origin.url !== undefined
        ? el("strong", {}, "Address ", el("code", {}, origin.url))
        : el("strong", {}, "Local only");
  return el(
    "li",
    {},
    label,
    el(
      "ul",
      {},
      ...origin.selections.map(({ index, ref, tools }) =>
        el(
          "li",
          {},
          `Item ${index + 1} — `,
          el("code", {}, tools.join(", ")),
          el("small", {}, ` (${ref.kind}: ${ref.id})`),
        ),
      ),
    ),
  );
}

function describeConflict(
  node: ViewNode,
  messages: ReadonlyMap<string, string>,
): ViewNode {
  if (typeof node === "string") return node;
  const { attrs } = node;
  if (
    node.tag === "input" &&
    attrs.type === "checkbox" &&
    attrs.name === "selected"
  ) {
    const id = messages.get(String(attrs.value));
    if (!id) return node;
    return {
      ...node,
      attrs: {
        ...attrs,
        "aria-invalid": "true",
        "aria-describedby": [attrs["aria-describedby"], id]
          .filter(Boolean)
          .join(" "),
      },
    };
  }
  return {
    ...node,
    children: node.children.map((child) => describeConflict(child, messages)),
  };
}

/** Add the preview to the existing form without submitting or changing any choice. */
export function saveSelectionServerConflictOriginView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const view = saveQuestionView(question, state);
  const servers = summarizeSaveSelectionServerOrigins(question, state.selected);
  const messages = new Map<string, string>();
  const announcements: string[] = [];
  const heading = "Selected tools by origin";
  const children: ViewNode[] = [el("h2", {}, heading)];
  if (!servers.length) children.push(el("p", {}, "No tools selected."));
  for (const [index, group] of servers.entries()) {
    children.push(el("h3", {}, group.server));
    if (group.hasOriginConflict) {
      const id = `save-origin-conflict-${index}`;
      const message = `Origin conflict for ${group.server}. The checked tools use different origins. Keep tools from only one origin for this server.`;
      children.push(el("p", { id, class: "error" }, message));
      announcements.push(message);
      for (const origin of group.origins) {
        for (const row of origin.selections)
          messages.set(String(row.index), id);
      }
    }
    children.push(el("ul", {}, ...group.origins.map(originView)));
  }

  const body = messages.size
    ? view.body.map((node) => describeConflict(node, messages))
    : view.body;
  return {
    ...view,
    body: [...body, el("section", { "aria-label": heading }, ...children)],
    announcement: announcements.length
      ? [view.announcement, ...announcements].filter(Boolean).join(" ")
      : view.announcement,
  };
}
