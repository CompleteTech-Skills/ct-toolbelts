import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { classifyNumericSecurityScore } from "../../core/src/site-scores.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

export type ResultRow = {
  id: string;
  kind: "skill" | "tool" | "belt";
  name: string;
  description?: string;
  provider: string | null;
  sources: readonly string[];
  trust: string;
  scores: readonly (SourceScore & { source: string })[];
  beltMatch?: {
    covers: boolean;
    matched: readonly string[];
    missing: readonly string[];
  };
};

export type SearchState =
  | { state: "empty" }
  | { state: "loading"; text: string }
  | {
      state: "results";
      text: string;
      rows: readonly ResultRow[];
      skipped: readonly SkippedSource[];
      selectedIds?: readonly string[];
      allSourcesFailed?: boolean;
      pendingSources?: readonly string[];
      unresolvedSelectionIds?: readonly string[];
      beltNotice?: string;
    }
  | {
      state: "offline";
      text: string;
      rows: readonly ResultRow[];
      skipped: readonly SkippedSource[];
      selectedIds?: readonly string[];
      beltNotice?: string;
    }
  | { state: "error"; text: string; message: string };

const TITLE = "Search skills, tools and belts";
const PICK_ITEMS_FORM_ID = "pick-items-form";

const SKIPPED_REASON_LABELS: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function retryTimeLabel(entry: SkippedSource): string {
  if (entry.reason !== "limit-reached" || entry.retryAt === undefined) {
    return "";
  }
  const date = new Date(entry.retryAt);
  if (!Number.isFinite(entry.retryAt) || !Number.isFinite(date.getTime())) {
    return "";
  }
  return ` (retry at ${date.toISOString()})`;
}

function searchForm(text: string): ViewNode {
  return actionForm(
    "search",
    {},
    el("label", { for: "search-text" }, "Search"),
    el("input", {
      id: "search-text",
      type: "search",
      name: "text",
      value: text,
      maxlength: "200",
    }),
    el("button", { type: "submit" }, "Search"),
  );
}

function renderSkipped(skipped: readonly SkippedSource[]): ViewNode {
  const counts = new Map<SkippedSource["reason"], number>();
  for (const { reason } of skipped) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const summary = [
    countLabel(skipped.length, "skipped source", "skipped sources"),
    ...Array.from(
      counts,
      ([reason, count]) => `${SKIPPED_REASON_LABELS[reason]} (${count})`,
    ),
  ].join(" · ");

  return el(
    "section",
    { "aria-label": "Skipped sources" },
    el("h3", {}, "Skipped sources"),
    el("p", {}, summary),
    el(
      "ul",
      {},
      ...skipped.map((entry, index) =>
        el(
          "li",
          { id: `skipped-${index}` },
          `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}${retryTimeLabel(entry)}`,
        ),
      ),
    ),
  );
}

function renderScore(score: SourceScore & { source: string }): string {
  const base = `${score.source}: ${score.label} ${score.value}`;
  const shown = score.max === undefined ? base : `${base} / ${score.max}`;
  return classifyNumericSecurityScore(score.source, score) === "warning"
    ? `Warning — ${shown}`
    : shown;
}

function renderRow(
  row: ResultRow,
  index: number,
  selectedIds: ReadonlySet<string>,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", { id: `result-name-${index}` }, row.name),
  ];
  const detailsId = `result-${index}-details`;
  const descriptionIds = [detailsId];

  if (row.description !== undefined && row.description !== "") {
    const id = `result-description-${index}`;
    children.push(el("p", { id }, row.description));
    descriptionIds.push(id);
  }

  children.push(
    el(
      "dl",
      { id: detailsId },
      el("dt", {}, "Kind"),
      el("dd", {}, row.kind),
      el("dt", {}, "Provider"),
      el("dd", {}, row.provider ?? "Provider not known"),
      el("dt", {}, "Sources"),
      el("dd", {}, row.sources.length > 0 ? row.sources.join(", ") : "None"),
      el("dt", {}, "Trust"),
      el("dd", {}, row.trust),
    ),
  );

  if (row.scores.length > 0) {
    const id = `result-scores-${index}`;
    // A list label would replace the site scores in the control's description.
    children.push(
      el(
        "ul",
        { id },
        ...row.scores.map((score) => el("li", {}, renderScore(score))),
      ),
    );
    descriptionIds.push(id);
  }

  if (row.kind === "belt") {
    if (row.beltMatch !== undefined) {
      if (row.beltMatch.matched.length > 0) {
        const id = `result-matched-needs-${index}`;
        children.push(
          el("p", { id }, "Covers: ", row.beltMatch.matched.join(", ")),
        );
        descriptionIds.push(id);
      }
      if (!row.beltMatch.covers && row.beltMatch.missing.length > 0) {
        const id = `result-missing-needs-${index}`;
        children.push(
          el("p", { id }, "Does not cover: ", row.beltMatch.missing.join(", ")),
        );
        descriptionIds.push(id);
      }
    }
    children.push(
      actionForm(
        "view-belt",
        { belt: row.id },
        el(
          "button",
          {
            type: "submit",
            id: `view-belt-${index}`,
            "aria-describedby": descriptionIds.join(" "),
          },
          "View belt: ",
          row.name,
        ),
      ),
    );
  } else {
    const checkboxId = `result-item-${index}`;
    children.push(
      el(
        "div",
        {},
        el("input", {
          id: checkboxId,
          type: "checkbox",
          name: "item",
          value: row.id,
          form: PICK_ITEMS_FORM_ID,
          "aria-describedby": descriptionIds.join(" "),
          ...(selectedIds.has(row.id) ? { checked: true } : {}),
        }),
        el("label", { for: checkboxId }, "Select ", row.name),
      ),
    );
  }

  return el("li", { id: `result-${index}` }, ...children);
}

function renderSelectionSummary(picked: readonly ResultRow[]): ViewNode {
  const skills = picked.filter((row) => row.kind === "skill").length;
  const tools = picked.filter((row) => row.kind === "tool").length;
  const children: ViewNode[] = [el("h2", {}, "Selected results")];

  if (picked.length === 0) {
    children.push(
      el("p", {}, "No individual results selected (0 skills, 0 tools)."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${countLabel(picked.length, "selected result", "selected results")}: ${countLabel(skills, "skill", "skills")}, ${countLabel(tools, "tool", "tools")}.`,
      ),
      el(
        "ul",
        { id: "selected-results-list" },
        ...picked.map((row) =>
          el(
            "li",
            { "data-selected-id": row.id },
            row.name,
            ` (${row.kind}, `,
            row.provider ?? "Provider not known",
            ")",
          ),
        ),
      ),
    );
  }

  return el("section", { id: "selection-summary" }, ...children);
}

function renderRows(
  rows: readonly ResultRow[],
  selectedIds?: readonly string[],
): ViewNode[] {
  const selected = new Set(selectedIds);
  const nodes: ViewNode[] = [
    el(
      "ol",
      { id: "search-results" },
      ...rows.map((row, index) => renderRow(row, index, selected)),
    ),
  ];

  // Put the summary next to its action so the heading excludes unselected rows.
  if (selectedIds !== undefined) {
    const picked = rows.filter(
      (row) => row.kind !== "belt" && selected.has(row.id),
    );
    nodes.push(renderSelectionSummary(picked));
  }

  const hasPickable = rows.some((row) => row.kind !== "belt");
  if (hasPickable) {
    const baseForm = actionForm(
      "pick-items",
      {},
      el(
        "button",
        { type: "submit", id: "pick-items-submit" },
        "Choose selected",
      ),
    );
    nodes.push({ ...baseForm, attrs: { id: PICK_ITEMS_FORM_ID } });
  }

  return nodes;
}

/** `respondingSources` counts successful sources, including those with no rows. */
export function searchStateFrom(
  text: string,
  rows: readonly ResultRow[],
  skipped: readonly SkippedSource[],
  respondingSources: number,
  beltNotice?: string,
): SearchState {
  const results = {
    text,
    rows,
    skipped,
    ...(beltNotice === undefined ? {} : { beltNotice }),
  };
  if (respondingSources === 0 && skipped.length > 0) {
    if (skipped.every((entry) => entry.reason === "offline")) {
      return { state: "offline", ...results };
    }
    return { state: "results", ...results, allSourcesFailed: true };
  }
  return { state: "results", ...results };
}

function renderBeltNotice(
  notice: string,
  rows: readonly ResultRow[],
): ViewNode {
  return el(
    "p",
    { id: "belt-search-notice" },
    notice,
    rows.some((row) => row.kind !== "belt")
      ? " Choose from the available individual skills and tools below."
      : "",
  );
}

export function searchView(s: SearchState): PickerView {
  switch (s.state) {
    case "empty":
      return {
        title: TITLE,
        body: [
          searchForm(""),
          el("p", {}, "Enter a search term to find skills, tools and belts."),
        ],
        announcement: null,
      };
    case "loading":
      return {
        title: TITLE,
        body: [
          searchForm(s.text),
          el("p", {}, "Searching for ", s.text, "..."),
        ],
        announcement: `Searching for ${s.text}.`,
      };
    case "error":
      return {
        title: TITLE,
        body: [
          searchForm(s.text),
          el("p", { class: "error" }, "Search failed: ", s.message),
        ],
        announcement: `Search failed: ${s.message}`,
      };
    case "offline": {
      const body: ViewNode[] = [
        searchForm(s.text),
        el("h2", {}, "Offline"),
        el("p", { class: "error" }, "You are offline. Showing saved results."),
      ];
      if (s.skipped.length > 0) {
        body.push(renderSkipped(s.skipped));
      }
      if (s.beltNotice !== undefined) {
        body.push(renderBeltNotice(s.beltNotice, s.rows));
      }
      if (s.rows.length === 0 && s.selectedIds !== undefined) {
        body.push(renderSelectionSummary([]));
      }
      if (s.rows.length > 0) {
        body.push(...renderRows(s.rows, s.selectedIds));
      } else {
        body.push(el("p", {}, "No saved results."));
      }
      return {
        title: TITLE,
        body,
        announcement: `Offline. ${countLabel(s.rows.length, "result", "results")}, ${countLabel(s.skipped.length, "skipped source", "skipped sources")}.`,
      };
    }
    case "results": {
      const body: ViewNode[] = [searchForm(s.text)];
      const allFailed = s.allSourcesFailed === true && s.skipped.length > 0;
      if (s.pendingSources && s.pendingSources.length > 0) {
        body.push(
          el(
            "section",
            { "aria-label": "Sources still searching" },
            el("h2", {}, "Still searching"),
            el("p", {}, s.pendingSources.join(", ")),
          ),
        );
      }
      if (allFailed) {
        body.push(el("h2", {}, "All sources failed"));
        body.push(
          el(
            "p",
            { class: "error" },
            s.rows.length > 0
              ? "Every attempted source failed. Showing available local results."
              : "Every attempted source failed. No sources responded.",
          ),
        );
        body.push(renderSkipped(s.skipped));
      } else if (s.skipped.length > 0) {
        body.push(el("h2", {}, "Partial results"));
        body.push(renderSkipped(s.skipped));
      }
      if (s.beltNotice !== undefined) {
        body.push(renderBeltNotice(s.beltNotice, s.rows));
      }
      if (s.rows.length === 0 && s.selectedIds !== undefined) {
        body.push(renderSelectionSummary([]));
      }
      if (s.rows.length === 0) {
        if (!allFailed) {
          body.push(
            el(
              "p",
              {},
              s.skipped.length > 0
                ? "No results from the sources that responded."
                : "No results",
            ),
          );
        }
      } else {
        body.push(...renderRows(s.rows, s.selectedIds));
      }
      if (s.unresolvedSelectionIds && s.unresolvedSelectionIds.length > 0) {
        body.push(
          el(
            "p",
            { class: "error", "aria-label": "Unresolved selections" },
            "Selected items no longer available: ",
            s.unresolvedSelectionIds.join(", "),
          ),
        );
      }
      let uncheckedCount = 0;
      if (
        (!s.pendingSources || s.pendingSources.length === 0) &&
        s.skipped.length > 0 &&
        s.selectedIds !== undefined &&
        s.selectedIds.length > 0
      ) {
        const rowIds = new Set<string>();
        for (const row of s.rows) {
          rowIds.add(row.id);
        }
        for (const id of s.selectedIds) {
          if (!rowIds.has(id)) {
            uncheckedCount += 1;
          }
        }
      }
      if (uncheckedCount > 0) {
        const skippedNames = s.skipped.map((entry) => entry.source).join(", ");
        body.push(
          el(
            "p",
            { "aria-label": "Selections could not be checked" },
            `${countLabel(uncheckedCount, "selected item", "selected items")} could not be checked because these sources were skipped: ${skippedNames}.`,
          ),
        );
      }
      const counts = `${countLabel(s.rows.length, "result", "results")}, ${countLabel(s.skipped.length, "skipped source", "skipped sources")}.`;
      return {
        title: TITLE,
        body,
        announcement: `${allFailed ? "All sources failed. " : ""}${counts}${s.pendingSources && s.pendingSources.length > 0 ? ` ${countLabel(s.pendingSources.length, "source still searching", "sources still searching")}.` : ""}${s.unresolvedSelectionIds && s.unresolvedSelectionIds.length > 0 ? ` ${countLabel(s.unresolvedSelectionIds.length, "selected item", "selected items")} no longer available.` : ""}${uncheckedCount > 0 ? ` ${countLabel(uncheckedCount, "selected item", "selected items")} could not be checked because sources were skipped: ${s.skipped.map((entry) => entry.source).join(", ")}.` : ""}`,
      };
    }
  }
}

export function readPicks(
  values: ActionValues,
  rows: readonly ResultRow[],
): { ok: true; ids: string[] } | { ok: false; message: string } {
  const raw = Object.hasOwn(values, "item") ? values.item : undefined;
  if (!raw || raw.length === 0) {
    return { ok: false, message: "Select at least one skill or tool." };
  }

  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    byId.set(row.id, row);
  }

  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of raw) {
    if (seen.has(id)) {
      return { ok: false, message: `Duplicate selection: ${id}.` };
    }
    const row = byId.get(id);
    if (!row) {
      return { ok: false, message: `Unknown item: ${id}.` };
    }
    if (row.kind === "belt") {
      return {
        ok: false,
        message: "Belts cannot be picked as items. Use View belt instead.",
      };
    }
    seen.add(id);
    ids.push(id);
  }

  return { ok: true, ids };
}
