/** Read-only discovery (`found_on`) and provider location summary for a valid file import preview. */

import type { SkillItem, ToolServerItem } from "../../core/src/belt-reader.ts";
import type { ImportResult, ImportRow } from "../../core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  type ImportReviewScreenOptions,
} from "./import-review-screen.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const UNSPECIFIED_FOUND_ON_LABEL = "Unspecified";

export type ImportSkillSourceLocation = {
  /** Zero-based position in belt.items. */
  readonly itemIndex: number;
  /** Zero-based position in the flattened preview.rows array, including tool rows. */
  readonly rowIndex: number;
  /** One-based position in the flattened preview.rows array, including tool rows. */
  readonly rowPosition: number;
  /** Stable row reference independent of display names. */
  readonly rowRef: string;
  readonly name: string;
  /** Repository owner where the skill actually lives (distinct from discovery sites). */
  readonly provider: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  /** Discovery sites recorded on this exact belt item, never inferred from another row. */
  readonly foundOn: readonly string[];
  /** Display label for foundOn; reads "Unspecified" when missing or empty. */
  readonly foundOnLabel: string;
  /** True only when this belt item explicitly recorded a non-empty found_on list. */
  readonly hasFoundOn: boolean;
};

export type ImportSourceLocationsSummary = {
  readonly previewId: string;
  readonly skills: readonly ImportSkillSourceLocation[];
  readonly totalItems: number;
  readonly totalRows: number;
  /** Inspecting discovery locations never grants approval or trust. */
  readonly approval: "none";
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function rowRefFor(rowPosition: number): string {
  return `row-${rowPosition}`;
}

function assertSkillRowMatches(
  item: SkillItem,
  row: ImportRow | undefined,
  itemIndex: number,
  rowIndex: number,
): asserts row is Extract<ImportRow, { kind: "skill" }> {
  if (row === undefined) {
    throw new TypeError(
      `Preview rows ended early before belt item ${itemIndex} (${item.name}) at row ${rowIndex}.`,
    );
  }
  const expectedProvider = item.repo.split("/")[1] ?? "";
  if (
    row.kind !== "skill" ||
    row.name !== item.name ||
    row.provider !== expectedProvider ||
    row.repo !== item.repo ||
    row.path !== item.path ||
    row.commit !== item.commit
  ) {
    throw new TypeError(
      `Preview row ${rowIndex} does not match skill belt item ${itemIndex} (${item.name}).`,
    );
  }
}

function assertToolRowMatches(
  item: ToolServerItem,
  toolIndex: number,
  row: ImportRow | undefined,
  itemIndex: number,
  rowIndex: number,
): void {
  const tool = item.tools[toolIndex]!;
  const expectedAddress = item.package ?? item.url ?? null;
  if (row === undefined) {
    throw new TypeError(
      `Preview rows ended early before tool item ${itemIndex} (${item.server}/${tool.name}) at row ${rowIndex}.`,
    );
  }
  if (
    row.kind !== "tool" ||
    row.server !== item.server ||
    row.tool !== tool.name ||
    row.fingerprint !== tool.fingerprint ||
    row.address !== expectedAddress
  ) {
    throw new TypeError(
      `Preview row ${rowIndex} does not match tool belt item ${itemIndex} (${item.server}/${tool.name}).`,
    );
  }
}

/**
 * Connect each skill in a valid preview to its own recorded `found_on` sites
 * alongside its actual repository, folder, full commit, and repository provider.
 * Returns null for invalid or failed import results.
 */
export function buildImportSourceLocations(
  result: ImportResult,
): ImportSourceLocationsSummary | null {
  if (result.status !== "preview") return null;

  const { belt, rows } = result;
  const skills: ImportSkillSourceLocation[] = [];
  let rowIndex = 0;

  for (const [itemIndex, item] of belt.items.entries()) {
    if (item.kind === "skill") {
      const row = rows[rowIndex];
      assertSkillRowMatches(item, row, itemIndex, rowIndex);

      const foundOn =
        item.found_on === undefined
          ? []
          : item.found_on.map((site) => cleanText(site));
      const hasFoundOn = foundOn.length > 0;
      const rowPosition = rowIndex + 1;

      skills.push(
        Object.freeze({
          itemIndex,
          rowIndex,
          rowPosition,
          rowRef: rowRefFor(rowPosition),
          name: cleanText(row.name),
          provider: cleanText(row.provider),
          repo: cleanText(row.repo),
          path: cleanText(row.path),
          commit: cleanText(row.commit),
          foundOn: Object.freeze(foundOn),
          foundOnLabel: hasFoundOn
            ? foundOn.join(", ")
            : UNSPECIFIED_FOUND_ON_LABEL,
          hasFoundOn,
        }),
      );

      rowIndex += 1;
      continue;
    }

    for (let toolIndex = 0; toolIndex < item.tools.length; toolIndex++) {
      assertToolRowMatches(
        item,
        toolIndex,
        rows[rowIndex],
        itemIndex,
        rowIndex,
      );
      rowIndex += 1;
    }
  }

  if (rowIndex !== rows.length) {
    throw new TypeError(
      `Preview has ${rows.length} rows, but belt items account for ${rowIndex} rows.`,
    );
  }

  return Object.freeze({
    previewId: importPreviewBinding(result),
    skills: Object.freeze(skills),
    totalItems: belt.items.length,
    totalRows: rows.length,
    approval: "none",
  });
}

function renderFoundOn(skill: ImportSkillSourceLocation): ViewNode[] {
  if (!skill.hasFoundOn) {
    return [UNSPECIFIED_FOUND_ON_LABEL];
  }
  return skill.foundOn.flatMap((site, index) =>
    index === 0 ? [el("code", {}, site)] : [", ", el("code", {}, site)],
  );
}

function renderSkillLocationRow(skill: ImportSkillSourceLocation): ViewNode {
  return el(
    "tr",
    {},
    el("td", {}, `Row ${skill.rowPosition} (${skill.rowRef})`),
    el("td", {}, skill.name),
    el("td", {}, ...renderFoundOn(skill)),
    el("td", {}, skill.provider),
    el(
      "td",
      {},
      el(
        "dl",
        {},
        el("dt", {}, "Repository"),
        el("dd", {}, el("code", {}, skill.repo)),
        el("dt", {}, "Folder"),
        el("dd", {}, el("code", {}, skill.path)),
        el("dt", {}, "Commit"),
        el("dd", {}, el("code", {}, skill.commit)),
      ),
    ),
  );
}

/**
 * Render a passive discovery-versus-provider section for a valid preview.
 * Returns null for invalid or failed import results.
 */
export function importSourceLocationsSection(
  result: ImportResult,
): ViewElement | null {
  const summary = buildImportSourceLocations(result);
  if (summary === null) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Discovery and provider locations"),
    el(
      "p",
      {},
      "Discovery sites (found_on) are informational labels recorded by the belt author showing where a skill was listed. The provider is the repository owner where the skill actually lives. No site is inferred from another row, and no source was contacted.",
    ),
  ];

  if (summary.skills.length === 0) {
    children.push(el("p", {}, "No skill items listed in this belt."));
  } else {
    children.push(
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Row"),
            el("th", {}, "Skill"),
            el("th", {}, "Discovery sites (found_on)"),
            el("th", {}, "Provider (repository owner)"),
            el("th", {}, "Actual location"),
          ),
        ),
        el("tbody", {}, ...summary.skills.map(renderSkillLocationRow)),
      ),
    );
  }

  return el("section", {}, ...children);
}

/**
 * Build the import review view accompanied by discovery and provider locations
 * for valid previews. Invalid and failed previews remain error views.
 */
export function importReviewSourceLocationsView(
  result: ImportResult,
  options?: ImportReviewScreenOptions,
): PickerView {
  const base = importReviewView(result, options);
  if (result.status !== "preview") return base;

  const section = importSourceLocationsSection(result);
  if (section === null) return base;

  const body = [...base.body];
  const insertAt = Math.max(0, body.length - 2);
  body.splice(insertAt, 0, section);

  return {
    title: base.title,
    body,
    announcement: base.announcement,
  };
}
