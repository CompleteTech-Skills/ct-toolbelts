import type { ResultRow } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

const CONTEXT_WORDS = 4;

function providerLabel(row: ResultRow): string {
  return row.provider ?? "Provider not known";
}

function tokens(description: string): string[] {
  return description.trim().split(/\s+/u).filter(Boolean);
}

function comparisonToken(token: string): string {
  return token.replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, "").toLowerCase();
}

function firstDifference(descriptions: readonly string[][]): number {
  const shortest = Math.min(
    ...descriptions.map((description) => description.length),
  );
  for (let index = 0; index < shortest; index += 1) {
    const first = comparisonToken(descriptions[0]![index]!);
    if (
      descriptions.some(
        (description) => comparisonToken(description[index]!) !== first,
      )
    ) {
      return index;
    }
  }
  if (descriptions.every((description) => description.length === shortest)) {
    const rawDifference = descriptions[0]!.findIndex((token, index) =>
      descriptions.some((description) => description[index] !== token),
    );
    if (rawDifference >= 0) return rawDifference;
  }
  return shortest;
}

function differencePassage(
  description: readonly string[],
  differenceIndex: number,
): ViewNode[] {
  const start = Math.max(0, differenceIndex - CONTEXT_WORDS);
  const end = Math.min(description.length, differenceIndex + CONTEXT_WORDS + 1);
  const passage: ViewNode[] = [];
  if (start > 0) passage.push("… ");
  if (differenceIndex >= description.length) {
    const before = description.slice(start).join(" ");
    if (before) passage.push(before, " ");
    passage.push(el("strong", {}, "Description ends here"));
  } else {
    passage.push(description.slice(start, differenceIndex).join(" "));
    if (differenceIndex > start) passage.push(" ");
    passage.push(el("strong", {}, description[differenceIndex]!));
    const after = description.slice(differenceIndex + 1, end);
    if (after.length > 0) passage.push(` ${after.join(" ")}`);
  }
  if (end < description.length) passage.push(" …");
  return passage;
}

function renderCollision(
  rows: readonly ResultRow[],
  indexes: readonly number[],
): ViewNode {
  const first = rows[indexes[0]!]!;
  const present = indexes.flatMap((index) => {
    const description = rows[index]!.description;
    return description === undefined || description.trim() === ""
      ? []
      : [{ index, text: description, words: tokens(description) }];
  });
  const indistinguishable =
    present.length > 1 &&
    present.every(
      (entry) =>
        entry.words.every((word, index) => word === present[0]!.words[index]) &&
        entry.words.length === present[0]!.words.length,
    );
  const differenceIndex =
    present.length > 1 && !indistinguishable
      ? firstDifference(present.map((entry) => entry.words))
      : -1;

  return el(
    "section",
    {
      "aria-label": `Results named ${first.name} from ${providerLabel(first)}`,
    },
    el("h3", {}, `${first.name} — ${providerLabel(first)}`),
    ...(indistinguishable
      ? [el("p", {}, "Descriptions are indistinguishable.")]
      : []),
    ...indexes.map((index) => {
      const row = rows[index]!;
      const entry = present.find((candidate) => candidate.index === index);
      const children: ViewNode[] = [
        el("p", {}, `Original result row ${index + 1} (${row.id})`),
      ];
      if (!entry) {
        children.push(el("p", {}, "Description is missing."));
      } else if (!indistinguishable && differenceIndex >= 0) {
        children.push(
          el("p", {}, ...differencePassage(entry.words, differenceIndex)),
        );
      } else {
        children.push(el("p", {}, entry.text));
      }
      return el("div", {}, ...children);
    }),
  );
}

/** Compare descriptions only within current rows sharing a name and provider label. */
export function pickerDescriptionCollisions(
  rows: readonly ResultRow[],
): ViewNode | null {
  const indexesByIdentity = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const key = JSON.stringify([row.name, providerLabel(row)]);
    const indexes = indexesByIdentity.get(key) ?? [];
    indexes.push(index);
    indexesByIdentity.set(key, indexes);
  });
  const collisions = [...indexesByIdentity.values()].filter(
    (indexes) => indexes.length > 1,
  );
  if (collisions.length === 0) return null;
  return el(
    "section",
    { "aria-label": "Same-name and provider description comparison" },
    el("h2", {}, "Same-name and provider description comparison"),
    ...collisions.map((indexes) => renderCollision(rows, indexes)),
  );
}
