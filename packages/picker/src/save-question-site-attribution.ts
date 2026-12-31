/** Read-only discovery-site attribution preview for selected save-question items. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewNode } from "./picker-view.ts";

export type SaveQuestionSiteAttribution = {
  readonly sites: readonly {
    readonly site: string;
    readonly folders: readonly {
      readonly name: string;
      readonly path: string;
    }[];
  }[];
  readonly unspecifiedSkills: readonly {
    readonly name: string;
    readonly path: string;
  }[];
  readonly selectedTools: readonly string[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

/** Describe the selected skills' recorded sites, keyed by their folder paths. */
export function describeSaveQuestionSiteAttribution(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveQuestionSiteAttribution {
  const selection = new Set(
    (
      selected ??
      question.items.filter((item) => item.checked).map((item) => item.ref)
    ).map(refKey),
  );
  const sites = new Map<string, Map<string, { name: string; path: string }>>();
  const unspecifiedSkills: { name: string; path: string }[] = [];
  const selectedTools: string[] = [];

  for (const entry of question.items) {
    if (!selection.has(refKey(entry.ref))) continue;
    if (entry.item.kind === "tool") {
      selectedTools.push(
        `${entry.item.server} (${entry.item.tools.map((tool) => tool.name).join(", ")})`,
      );
      continue;
    }
    const folder = { name: entry.item.name, path: entry.item.path };
    const foundOn = entry.item.found_on ?? [];
    if (foundOn.length === 0) {
      unspecifiedSkills.push(folder);
      continue;
    }
    for (const site of foundOn) {
      let folders = sites.get(site);
      if (folders === undefined) {
        folders = new Map();
        sites.set(site, folders);
      }
      folders.set(folder.path, folder);
    }
  }

  return Object.freeze({
    sites: Object.freeze(
      [...sites].map(([site, folders]) =>
        Object.freeze({
          site,
          folders: Object.freeze(
            [...folders.values()].map((folder) => Object.freeze(folder)),
          ),
        }),
      ),
    ),
    unspecifiedSkills: Object.freeze(
      unspecifiedSkills.map((folder) => Object.freeze(folder)),
    ),
    selectedTools: Object.freeze(selectedTools),
  });
}

function folderNode(folder: { name: string; path: string }): ViewNode {
  return el("li", {}, folder.name, " — ", el("code", {}, folder.path));
}

/** Render the attribution as informational context; it does not imply trust. */
export function saveQuestionSiteAttributionView(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewNode {
  const attribution = describeSaveQuestionSiteAttribution(question, selected);
  const content: ViewNode[] = [
    el("h3", {}, "Discovery sites recorded for selected skills"),
  ];
  if (attribution.sites.length === 0) {
    content.push(
      el("p", {}, "No selected skills have recorded discovery sites."),
    );
  } else {
    for (const { site, folders } of attribution.sites) {
      content.push(
        el(
          "section",
          {},
          el("h4", {}, el("code", {}, site)),
          el("ul", {}, ...folders.map(folderNode)),
        ),
      );
    }
  }
  if (attribution.unspecifiedSkills.length > 0) {
    content.push(
      el("h4", {}, "Selected skills without found_on"),
      el("ul", {}, ...attribution.unspecifiedSkills.map(folderNode)),
    );
  }
  if (attribution.selectedTools.length > 0) {
    content.push(
      el("h4", {}, "Selected tools (no skill discovery sites)"),
      el(
        "ul",
        {},
        ...attribution.selectedTools.map((tool) => el("li", {}, tool)),
      ),
    );
  }
  content.push(
    el(
      "p",
      {},
      "Discovery sites are informational labels and do not grant trust.",
    ),
  );
  return el(
    "section",
    { "aria-label": "Save attribution preview" },
    ...content,
  );
}
