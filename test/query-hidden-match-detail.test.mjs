import assert from "node:assert/strict";
import test from "node:test";
import { queryHiddenMatchDetail } from "../packages/core/src/query-hidden-match-detail.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "Release checklist",
    kind: overrides.kind ?? marked("skill"),
    sources: marked(["https://example.test/item"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
  };
}

test("explains every failed filter for a hidden match beyond the suggestions", () => {
  const entries = [
    entry("hidden-target", {
      category: marked("testing-and-quality", "stated"),
      tasks: marked(
        [{ verb: "review", object: "release checklist" }],
        "worked-out",
      ),
      useCases: marked(["prepare a release checklist"], "stated"),
    }),
    ...Array.from({ length: 5 }, (_, index) =>
      entry(`hidden-decoy-${index}`, {
        name: `Release checklist ${index}`,
        kind: marked("skill"),
        category: marked("testing-and-quality"),
      }),
    ),
  ];
  const query = {
    text: "release checklist",
    filters: {
      kind: "belt",
      category: "documents-and-files",
      task: "publish package",
      useCase: "audit dependency",
    },
  };

  assert.equal(searchIndex(entries, query).hidden.best.length, 3);
  assert.equal(
    searchIndex(entries, query).hidden.best.some(
      (hit) => hit.id === "hidden-target",
    ),
    false,
  );
  assert.deepEqual(queryHiddenMatchDetail(entries, "hidden-target", query), {
    status: "available",
    id: "hidden-target",
    matched: [
      { field: "name", word: "release" },
      { field: "task", word: "release" },
      { field: "useCase", word: "release" },
      { field: "name", word: "checklist" },
      { field: "task", word: "checklist" },
      { field: "useCase", word: "checklist" },
    ],
    failures: [
      {
        field: "kind",
        requested: "belt",
        stored: { status: "stated", value: "skill" },
      },
      {
        field: "category",
        requested: "documents-and-files",
        stored: { status: "stated", value: "testing-and-quality" },
      },
      {
        field: "task",
        requested: "publish package",
        stored: { status: "inferred", value: ["review release checklist"] },
      },
      {
        field: "useCase",
        requested: "audit dependency",
        stored: { status: "stated", value: ["prepare a release checklist"] },
      },
    ],
  });
});

test("reports absent fields and a matching use case as distinct outcomes", () => {
  const target = entry("missing-fields", {
    useCases: marked(["prepare a release checklist"], "worked-out"),
  });
  const result = queryHiddenMatchDetail([target], "missing-fields", {
    text: "release checklist",
    filters: { category: "documents-and-files", useCase: "prepare release" },
  });

  assert.deepEqual(result, {
    status: "available",
    id: "missing-fields",
    matched: [
      { field: "name", word: "release" },
      { field: "useCase", word: "release" },
      { field: "name", word: "checklist" },
      { field: "useCase", word: "checklist" },
    ],
    failures: [
      {
        field: "category",
        requested: "documents-and-files",
        stored: { status: "absent" },
      },
    ],
  });
});

test("returns unavailable for a missing id without same-name substitution", () => {
  const entries = [entry("other-id", { name: "Same name" })];
  assert.deepEqual(
    queryHiddenMatchDetail(entries, "missing-id", {
      text: "release checklist",
      filters: { kind: "belt" },
    }),
    { status: "unavailable", reason: "missing-id", id: "missing-id" },
  );
});

test("does not disturb the ordinary paging contract", () => {
  const entries = Array.from({ length: 6 }, (_, index) =>
    entry(`page-${index}`, { name: `Release checklist ${index}` }),
  );
  const first = searchIndex(entries, { text: "release checklist", limit: 2 });
  const second = searchIndex(entries, {
    text: "release checklist",
    limit: 2,
    offset: first.nextOffset,
  });
  assert.equal(first.hits.length, 2);
  assert.equal(first.nextOffset, 2);
  assert.equal(second.hits.length, 2);
  assert.equal(second.nextOffset, 4);
  assert.notDeepEqual(
    first.hits.map((hit) => hit.id),
    second.hits.map((hit) => hit.id),
  );
});
