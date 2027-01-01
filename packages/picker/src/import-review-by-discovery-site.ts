/** Read-only navigation from a file's discovery labels to its complete review. */
import type { ImportResult } from "../../core/src/import-preview.ts";
import {
  importReviewView,
  readImportReviewAction,
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  type ImportReviewActionResult,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  buildImportSourceLocations,
  type ImportSkillSourceLocation,
} from "./import-review-source-locations.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export const IMPORT_DISCOVERY_SITE_ACTION = "import-discovery-site";
export const IMPORT_DISCOVERY_RETURN_ACTION = "import-discovery-return";

export type ImportDiscoverySiteGroup = {
  /** Null covers both an omitted found_on field and an empty list. */
  readonly site: string | null;
  readonly skills: readonly ImportSkillSourceLocation[];
};

export type ImportDiscoverySiteIndex = {
  readonly previewId: string;
  readonly totalRows: number;
  readonly groups: readonly ImportDiscoverySiteGroup[];
};

/** Keep the first appearance of each site and the original order within it. */
export function buildImportDiscoverySiteIndex(
  result: ImportResult,
): ImportDiscoverySiteIndex | null {
  const locations = buildImportSourceLocations(result);
  if (!locations) return null;

  const groups = new Map<string | null, ImportSkillSourceLocation[]>();
  for (const skill of locations.skills) {
    for (const site of skill.hasFoundOn ? skill.foundOn : [null]) {
      const group = groups.get(site);
      if (group) group.push(skill);
      else groups.set(site, [skill]);
    }
  }

  return Object.freeze({
    previewId: locations.previewId,
    totalRows: locations.totalRows,
    groups: Object.freeze(
      Array.from(groups, ([site, skills]) =>
        Object.freeze({ site, skills: Object.freeze(skills) }),
      ),
    ),
  });
}

// Parentheses are outside the belt schema's site ID alphabet.
function siteValue(group: ImportDiscoverySiteGroup): string {
  return group.site ?? "(none)";
}

function sitePicker(
  index: ImportDiscoverySiteIndex,
  selected?: ImportDiscoverySiteGroup,
): ViewElement {
  return actionForm(
    IMPORT_DISCOVERY_SITE_ACTION,
    { fileId: index.previewId },
    el("label", { for: "discovery-site" }, "Discovery site"),
    el(
      "select",
      { id: "discovery-site", name: "site" },
      ...index.groups.map((group) =>
        el(
          "option",
          {
            value: siteValue(group),
            ...(group === selected ? { selected: true } : {}),
          },
          `${group.site ?? "No recorded site"} (${group.skills.length})`,
        ),
      ),
    ),
    el("button", { type: "submit" }, "Show skills"),
  );
}

function withSitePicker(
  base: PickerView,
  index: ImportDiscoverySiteIndex | null,
): PickerView {
  if (!index?.groups.length) return base;
  const directory = el(
    "section",
    {},
    el("h3", {}, "Skills by discovery site"),
    el(
      "p",
      {},
      "The file records where each skill was listed. A skill can appear on several sites. Its repository owner is the provider.",
    ),
    sitePicker(index),
  );
  // Leave any notice and the belt summary ahead of the site controls.
  const body = [...base.body];
  const heading = body.findIndex(
    (node) => typeof node !== "string" && node.tag === "h3",
  );
  body.splice(heading < 0 ? 0 : heading, 0, directory);
  return { ...base, body };
}

export function importReviewByDiscoverySiteView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  return withSitePicker(
    importReviewView(result, options),
    buildImportDiscoverySiteIndex(result),
  );
}

function groupView(
  index: ImportDiscoverySiteIndex,
  group: ImportDiscoverySiteGroup,
): PickerView {
  const heading =
    group.site === null
      ? "Skills with no recorded site"
      : `Skills listed on ${group.site}`;
  return {
    title: "Import review",
    announcement: `${heading} (${group.skills.length}).`,
    body: [
      el("h2", {}, heading),
      sitePicker(index, group),
      el(
        "p",
        {},
        "Row numbers refer to the complete list of skills and tools. Return to that list to continue.",
      ),
      el(
        "ul",
        {},
        ...group.skills.map((skill) =>
          el(
            "li",
            {},
            el(
              "h3",
              {},
              `Row ${skill.rowPosition} of ${index.totalRows} — ${skill.name}`,
            ),
            el(
              "dl",
              {},
              el("dt", {}, "Discovery sites recorded in the file"),
              el(
                "dd",
                {},
                skill.hasFoundOn ? skill.foundOnLabel : "No recorded site",
              ),
              el("dt", {}, "Repository provider (owner)"),
              el("dd", {}, skill.provider),
              el("dt", {}, "Repository"),
              el("dd", {}, el("code", {}, skill.repo)),
              el("dt", {}, "Folder"),
              el("dd", {}, el("code", {}, skill.path)),
              el("dt", {}, "Commit"),
              el("dd", {}, el("code", {}, skill.commit)),
            ),
          ),
        ),
      ),
      actionForm(
        IMPORT_DISCOVERY_RETURN_ACTION,
        { fileId: index.previewId },
        el("button", { type: "submit" }, "Return to complete list"),
      ),
      actionForm(
        IMPORT_REVIEW_CANCEL_ACTION,
        {},
        el("button", { type: "submit" }, "Cancel import"),
      ),
    ],
  };
}

function single(values: ActionValues, key: string): string | undefined {
  if (
    !values ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    !Object.hasOwn(values, key)
  )
    return undefined;
  const field = values[key];
  return Array.isArray(field) &&
    field.length === 1 &&
    typeof field[0] === "string"
    ? field[0]
    : undefined;
}

export type ImportDiscoverySiteActionResult =
  | ImportReviewActionResult
  | { status: "selected"; group: ImportDiscoverySiteGroup; view: PickerView }
  | { status: "returned"; view: PickerView };

/** Navigation always uses the file binding, independent of a custom continue ID. */
export function readImportReviewDiscoverySiteAction(
  values: ActionValues,
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): ImportDiscoverySiteActionResult {
  const action = single(values, "action");
  if (
    action !== IMPORT_DISCOVERY_SITE_ACTION &&
    action !== IMPORT_DISCOVERY_RETURN_ACTION
  ) {
    // Only the complete review's own form can continue.
    const mixed =
      action === IMPORT_REVIEW_CONTINUE_ACTION &&
      (Object.hasOwn(values, "site") || Object.hasOwn(values, "fileId"));
    const reply = readImportReviewAction(mixed ? {} : values, result, options);
    if (reply.status !== "refreshed") return reply;
    return {
      ...reply,
      view: withSitePicker(reply.view, buildImportDiscoverySiteIndex(result)),
    };
  }
  const index = buildImportDiscoverySiteIndex(result);
  if (!index || single(values, "fileId") !== index.previewId) {
    const message =
      "The file preview has changed. Review the current list again.";
    return {
      status: "refreshed",
      reason: index ? "invalid-preview-binding" : "not-previewable",
      message,
      view: withSitePicker(
        importReviewView(result, { ...options, notice: message }),
        index,
      ),
    };
  }
  if (action === IMPORT_DISCOVERY_RETURN_ACTION) {
    return {
      status: "returned",
      view: withSitePicker(importReviewView(result, options), index),
    };
  }
  const site = single(values, "site");
  const group = index.groups.find((entry) => siteValue(entry) === site);
  if (!group) {
    const message = "Choose a discovery site from the current list.";
    return {
      status: "refreshed",
      reason: "invalid-action",
      message,
      view: withSitePicker(
        importReviewView(result, { ...options, notice: message }),
        index,
      ),
    };
  }
  return { status: "selected", group, view: groupView(index, group) };
}
