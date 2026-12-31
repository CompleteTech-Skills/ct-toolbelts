/** Review discovery metadata for the current save-question skill selection. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SaveQuestionSkillProvenance = {
  readonly name: string;
  readonly repo: string;
  readonly folder: string;
  readonly foundOn: readonly string[];
  readonly discoveryKnown: boolean;
};

export type SaveQuestionProvenanceSummary = {
  readonly skills: readonly SaveQuestionSkillProvenance[];
  readonly toolCount: number;
  readonly trustImplied: false;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

/** Summarize provenance for selected skills; absent sites are never inferred. */
export function summarizeSaveQuestionProvenance(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): SaveQuestionProvenanceSummary {
  const entries = new Map(
    question.items.map((entry) => [refKey(entry.ref), entry]),
  );
  const refs =
    selected ??
    question.items.filter((entry) => entry.checked).map((entry) => entry.ref);
  const selectedKeys = new Set<string>();
  for (const ref of refs) {
    if (
      ref &&
      typeof ref === "object" &&
      typeof ref.kind === "string" &&
      typeof ref.id === "string" &&
      entries.has(refKey(ref))
    ) {
      selectedKeys.add(refKey(ref));
    }
  }

  const skills: SaveQuestionSkillProvenance[] = [];
  let toolCount = 0;
  for (const entry of question.items) {
    if (!selectedKeys.has(refKey(entry.ref))) continue;
    if (entry.item.kind === "tool") {
      toolCount += entry.item.tools.length;
      continue;
    }
    const foundOn =
      entry.item.found_on?.filter(
        (site, index, all) =>
          typeof site === "string" &&
          site.trim() !== "" &&
          all.indexOf(site) === index,
      ) ?? [];
    skills.push(
      Object.freeze({
        name: entry.item.name,
        repo: entry.item.repo,
        folder: entry.item.path,
        foundOn: Object.freeze([...foundOn]),
        discoveryKnown: foundOn.length > 0,
      }),
    );
  }

  return Object.freeze({
    skills: Object.freeze(skills),
    toolCount,
    trustImplied: false,
  });
}

/** Render repository, folder, and discovery sites as separate review fields. */
export function renderSaveQuestionProvenanceReview(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): ViewElement {
  const summary = summarizeSaveQuestionProvenance(question, selected);
  const children: ViewNode[] = [el("h3", {}, "Skill discovery provenance")];
  if (summary.skills.length === 0) {
    children.push(el("p", {}, "No skills selected."));
  } else {
    children.push(
      el(
        "ul",
        {},
        ...summary.skills.map((skill) =>
          el(
            "li",
            {},
            el("strong", {}, skill.name),
            el("p", {}, `Repository: ${skill.repo}`),
            el("p", {}, `Folder: ${skill.folder}`),
            el(
              "p",
              {},
              skill.discoveryKnown
                ? `Found on: ${skill.foundOn.join(", ")}`
                : "Discovery information unavailable.",
            ),
          ),
        ),
      ),
    );
  }
  if (summary.toolCount > 0) {
    children.push(
      el(
        "p",
        {},
        `${summary.toolCount} ${summary.toolCount === 1 ? "tool" : "tools"} selected; discovery sites apply to skills.`,
      ),
    );
  }
  children.push(el("p", {}, "Discovery labels do not imply trust."));
  return el(
    "section",
    { "aria-label": "Skill discovery provenance" },
    ...children,
  );
}
