/** Read-only preview showing how selected items will be grouped in the saved belt. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SaveReviewGroupedTool = {
  readonly name: string;
  readonly fingerprint: string;
  readonly ref: ItemRef;
  readonly label: string;
};

export type SaveReviewServerGroup = {
  readonly server: string;
  readonly toolCount: number;
  readonly tools: readonly SaveReviewGroupedTool[];
};

export type SaveReviewSkillEntry = {
  readonly ref: ItemRef;
  readonly label: string;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

export type SaveReviewServerGroupTotals = {
  readonly isEmpty: boolean;
  readonly selectedItemCount: number;
  readonly skillCount: number;
  readonly toolCount: number;
  readonly serverCount: number;
  readonly fileEntryCount: number;
  readonly conflicts: readonly string[];
  readonly skills: readonly SaveReviewSkillEntry[];
  readonly serverGroups: readonly SaveReviewServerGroup[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Group the selected references from `question` the same way saving does:
 * individual tools are grouped under their actual server entry, and skills are
 * listed separately.
 *
 * Distinguishes the number of selected tools (`toolCount`) from the number of
 * server entries the saved belt file will contain (`serverCount`). Defaults to
 * `question`'s initially checked (used) items when `selected` is omitted.
 * Never mutates inputs and never triggers a save.
 */
export function summarizeSaveReviewServerGroups(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveReviewServerGroupTotals {
  const knownKeys = new Set(question.items.map((entry) => refKey(entry.ref)));
  const selectedKeys = new Set<string>();
  const sourceSelection =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);

  for (const ref of sourceSelection) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string"
    ) {
      const key = refKey(ref);
      if (knownKeys.has(key)) {
        selectedKeys.add(key);
      }
    }
  }

  let selectedItemCount = 0;
  let toolCount = 0;
  const selectedItems = question.items
    .filter((entry) => selectedKeys.has(refKey(entry.ref)))
    .map((entry) => entry.item);
  const conflicts = mergeBeltItems([], selectedItems).conflicts;
  const skills: SaveReviewSkillEntry[] = [];
  const seenSkillKeys = new Set<string>();
  const serverGroupsMap = new Map<
    string,
    { tools: SaveReviewGroupedTool[]; seenToolNames: Set<string> }
  >();

  for (const entry of question.items) {
    if (!selectedKeys.has(refKey(entry.ref))) continue;
    selectedItemCount++;

    if (entry.item.kind === "skill") {
      const skillKey = `${entry.item.repo}\0${entry.item.path}`;
      if (!seenSkillKeys.has(skillKey)) {
        seenSkillKeys.add(skillKey);
        skills.push(
          Object.freeze({
            ref: freezeRef(entry.ref),
            label: entry.label,
            name: entry.item.name,
            repo: entry.item.repo,
            path: entry.item.path,
            commit: entry.item.commit,
          }),
        );
      }
      continue;
    }

    let group = serverGroupsMap.get(entry.item.server);
    if (!group) {
      group = { tools: [], seenToolNames: new Set<string>() };
      serverGroupsMap.set(entry.item.server, group);
    }

    for (const tool of entry.item.tools) {
      if (!group.seenToolNames.has(tool.name)) {
        group.seenToolNames.add(tool.name);
        toolCount++;
        group.tools.push(
          Object.freeze({
            name: tool.name,
            fingerprint: tool.fingerprint,
            ref: freezeRef(entry.ref),
            label: entry.label,
          }),
        );
      }
    }
  }

  const serverGroups: SaveReviewServerGroup[] = [];
  for (const [server, group] of serverGroupsMap) {
    serverGroups.push(
      Object.freeze({
        server,
        toolCount: group.tools.length,
        tools: Object.freeze([...group.tools]),
      }),
    );
  }

  const skillCount = skills.length;
  const serverCount = serverGroups.length;
  const fileEntryCount = skillCount + serverCount;

  return Object.freeze({
    isEmpty: fileEntryCount === 0 && toolCount === 0,
    selectedItemCount,
    skillCount,
    toolCount,
    serverCount,
    fileEntryCount,
    conflicts: Object.freeze([...conflicts]),
    skills: Object.freeze(skills),
    serverGroups: Object.freeze(serverGroups),
  });
}

/**
 * Render a standalone, read-only picker section showing how selected tools
 * will be grouped under each server entry and listing skills separately.
 * Never includes form controls or triggers a save.
 */
export function saveReviewServerGroupTotals(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement {
  const totals = summarizeSaveReviewServerGroups(question, selected);
  const children: ViewNode[] = [
    el("h3", {}, "Saved belt grouping preview"),
    el("p", {}, "Preview only. Nothing is saved until you choose Save."),
  ];

  if (totals.conflicts.length > 0) {
    children.push(
      el("p", {}, "This selection cannot be saved because of conflicts:"),
      el(
        "ul",
        {},
        ...totals.conflicts.map((conflict) => el("li", {}, conflict)),
      ),
    );
    return el(
      "section",
      { "aria-label": "Saved belt grouping preview" },
      ...children,
    );
  }

  if (totals.isEmpty) {
    children.push(
      el(
        "p",
        {},
        "No items selected (0 skills, 0 tools, and 0 server entries). Nothing will be saved.",
      ),
    );
    return el(
      "section",
      { "aria-label": "Saved belt grouping preview" },
      ...children,
    );
  }

  children.push(
    el(
      "p",
      {},
      `Saved belt file entries: ${formatCount(totals.skillCount, "skill", "skills")} and ${formatCount(totals.serverCount, "server entry", "server entries")} (${totals.fileEntryCount} total).`,
    ),
    el(
      "p",
      {},
      totals.toolCount > 0
        ? `Selected tools: ${formatCount(totals.toolCount, "tool", "tools")} grouped into ${formatCount(totals.serverCount, "server entry", "server entries")}.`
        : "Selected tools: 0 tools (0 server entries).",
    ),
  );

  if (totals.serverGroups.length > 0) {
    children.push(
      el("h4", {}, `Tools by server (${totals.serverCount})`),
      el(
        "ul",
        {},
        ...totals.serverGroups.map((group) =>
          el(
            "li",
            {},
            el("strong", {}, group.server),
            `: ${formatCount(group.toolCount, "tool", "tools")}`,
            el("ul", {}, ...group.tools.map((tool) => el("li", {}, tool.name))),
          ),
        ),
      ),
    );
  } else {
    children.push(
      el("h4", {}, "Tools by server (0)"),
      el("p", {}, "No tools selected."),
    );
  }

  if (totals.skills.length > 0) {
    children.push(
      el("h4", {}, `Skills (${totals.skillCount})`),
      el(
        "ul",
        {},
        ...totals.skills.map((skill) =>
          el(
            "li",
            {},
            skill.label,
            el("small", {}, ` (${skill.ref.kind}: ${skill.ref.id})`),
          ),
        ),
      ),
    );
  } else {
    children.push(
      el("h4", {}, "Skills (0)"),
      el("p", {}, "No skills selected."),
    );
  }

  return el(
    "section",
    { "aria-label": "Saved belt grouping preview" },
    ...children,
  );
}
