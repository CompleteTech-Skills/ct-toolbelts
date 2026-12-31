/** Read-only explanation of which imported belt fields become local filters. */

import {
  CATEGORIES,
  type Category,
  type Task,
} from "../../core/src/index-entry.ts";
import type { ImportPreviewResult } from "./import-review-screen.ts";
import { el, type ViewNode } from "./picker-view.ts";

const categorySet: ReadonlySet<string> = new Set(CATEGORIES);
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function structuredTask(label: string): Task | undefined {
  const match = /^([A-Za-z]+)\s+(.+)$/.exec(label.trim());
  if (!match) return undefined;
  const verb = match[1]!.toLowerCase();
  const object = match[2]!.trim();
  if (verb.length > 120 || object.length === 0 || object.length > 120) {
    return undefined;
  }
  return { verb, object };
}

function text(value: string): ViewNode {
  return el("span", {}, value);
}

/** Render the preview's source wording beside the filters the library will build. */
export function importDiscoveryReview(preview: ImportPreviewResult): ViewNode {
  const labels = preview.belt.tasks ?? [];
  const structured = labels.flatMap((label) => {
    const task = structuredTask(label);
    return task === undefined ? [] : [`${task.verb} ${task.object}`];
  });
  const unstructured = labels.filter(
    (label) => structuredTask(label) === undefined,
  );
  const category = preview.belt.category;
  const recognizedCategory =
    category !== undefined && categorySet.has(category)
      ? (category as Category)
      : undefined;

  return el(
    "section",
    { "aria-label": "Local search fields" },
    el("h3", {}, "Local search fields after saving"),
    el(
      "p",
      {},
      "This read-only preview uses the same task and category rules as the local library index.",
    ),
    el("h4", {}, "Task labels"),
    labels.length === 0
      ? el("p", {}, "No task labels provided.")
      : el(
          "ul",
          {},
          ...labels.map((label, index) =>
            el(
              "li",
              {},
              text(cleanText(label)),
              structuredTask(label) === undefined
                ? el(
                    "span",
                    {},
                    " — kept as belt text; not a structured task filter",
                  )
                : el(
                    "span",
                    {},
                    ` — searchable task: ${cleanText(structured[indexOfStructured(labels, index)]!)}`,
                  ),
            ),
          ),
        ),
    el("h4", {}, "Category"),
    category === undefined
      ? el("p", {}, "No category provided.")
      : recognizedCategory === undefined
        ? el(
            "p",
            {},
            text(cleanText(category)),
            " — kept as belt text; not a structured category filter",
          )
        : el(
            "p",
            {},
            text(cleanText(category)),
            " — searchable category filter",
          ),
    unstructured.length > 0
      ? el(
          "p",
          {},
          "Labels without a structured task filter remain unchanged in the belt.",
        )
      : el("p", {}, "Every task label becomes a structured task filter."),
  );
}

function indexOfStructured(
  labels: readonly string[],
  sourceIndex: number,
): number {
  let structuredIndex = 0;
  for (let index = 0; index < sourceIndex; index += 1) {
    if (structuredTask(labels[index]!) !== undefined) structuredIndex += 1;
  }
  return structuredIndex;
}
