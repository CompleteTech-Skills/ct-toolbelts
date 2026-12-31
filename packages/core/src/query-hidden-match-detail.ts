import type { IndexEntry } from "./index-entry.ts";
import {
  entryDetails,
  searchIndex,
  type FieldMatch,
  type IndexQuery,
} from "./index-search.ts";

export type HiddenFilterField = "kind" | "category" | "task" | "useCase";

export type HiddenStoredValue =
  | { status: "absent" }
  | { status: "stated" | "inferred"; value: string | string[] };

export type HiddenFilterFailure = {
  field: HiddenFilterField;
  requested: string;
  stored: HiddenStoredValue;
};

export type HiddenMatchDetail =
  | {
      status: "unavailable";
      reason: "missing-id" | "not-hidden-match";
      id: string;
    }
  | {
      status: "available";
      id: string;
      matched: FieldMatch[];
      failures: HiddenFilterFailure[];
    };

function originStatus(origin: "stated" | "worked-out"): "stated" | "inferred" {
  return origin === "stated" ? "stated" : "inferred";
}

function storedValues(
  entry: IndexEntry,
  field: HiddenFilterField,
): HiddenStoredValue {
  switch (field) {
    case "kind":
      return {
        status: originStatus(entry.kind.origin),
        value: entry.kind.value,
      };
    case "category":
      return entry.category === undefined
        ? { status: "absent" }
        : {
            status: originStatus(entry.category.origin),
            value: entry.category.value,
          };
    case "task":
      return entry.tasks === undefined
        ? { status: "absent" }
        : {
            status: originStatus(entry.tasks.origin),
            value: entry.tasks.value.map(
              (task) => `${task.verb} ${task.object}`,
            ),
          };
    case "useCase":
      return entry.useCases === undefined
        ? { status: "absent" }
        : {
            status: originStatus(entry.useCases.origin),
            value: [...entry.useCases.value],
          };
  }
}

function requestedValue(
  query: IndexQuery,
  field: HiddenFilterField,
): string | undefined {
  switch (field) {
    case "kind":
      return query.filters?.kind;
    case "category":
      return query.filters?.category;
    case "task":
      return query.filters?.task;
    case "useCase":
      return query.filters?.useCase;
  }
}

export function queryHiddenMatchDetail(
  entries: readonly IndexEntry[],
  id: string,
  query: IndexQuery,
): HiddenMatchDetail {
  const entry = entryDetails(entries, id);
  if (entry === undefined)
    return { status: "unavailable", reason: "missing-id", id };

  if (!/[\p{L}\p{M}\p{N}]/u.test(query.text ?? "")) {
    return { status: "unavailable", reason: "not-hidden-match", id };
  }

  const textResult = searchIndex([entry], { text: query.text, limit: 1 });
  if (textResult.hits.length === 0) {
    return { status: "unavailable", reason: "not-hidden-match", id };
  }

  const filteredResult = searchIndex([entry], {
    text: query.text,
    filters: query.filters,
    limit: 1,
  });
  const hiddenBy = filteredResult.hidden.best.find(
    (hit) => hit.id === id,
  )?.hiddenBy;
  if (hiddenBy === undefined) {
    return { status: "unavailable", reason: "not-hidden-match", id };
  }

  const failures = hiddenBy.flatMap((field): HiddenFilterFailure[] => {
    const requested = requestedValue(query, field);
    return requested === undefined
      ? []
      : [{ field, requested, stored: storedValues(entry, field) }];
  });

  return {
    status: "available",
    id,
    matched: textResult.hits[0].matched,
    failures,
  };
}
