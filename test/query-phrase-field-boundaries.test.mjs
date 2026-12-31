import assert from "node:assert/strict";
import test from "node:test";
import { explainQueryPhraseFieldBoundaries } from "../packages/core/src/query-phrase-field-boundaries.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, overrides = {}) => ({
  id,
  name: `Item ${id}`,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("reports split task words as separate source values without inventing a task", () => {
  const entries = [
    entry("split", {
      tasks: marked(
        [
          { verb: "audit", object: "alpha files" },
          { verb: "review", object: "beta records" },
        ],
        "worked-out",
      ),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "split", {
    text: "audit records",
  });

  assert.equal(detail.status, "available");
  assert.deepEqual(detail.fields, [
    {
      field: "task",
      origin: "worked-out",
      matchedWords: ["audit", "records"],
      values: [
        {
          value: "audit alpha files",
          matchedWords: ["audit"],
          accountsForEveryMatchedWord: false,
        },
        {
          value: "review beta records",
          matchedWords: ["records"],
          accountsForEveryMatchedWord: false,
        },
      ],
      anySingleValueAccountsForEveryMatchedWord: false,
    },
  ]);
});

test("deduplicates repeated query words and lists every equally good value in source order", () => {
  const entries = [
    entry("equal", {
      useCases: marked(
        ["audit records", "audit reports", "review records"],
        "stated",
      ),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "equal", {
    text: "audit audit records records",
  });

  assert.equal(detail.status, "available");
  assert.deepEqual(detail.fields[0], {
    field: "useCase",
    origin: "stated",
    matchedWords: ["audit", "records"],
    values: [
      {
        value: "audit records",
        matchedWords: ["audit", "records"],
        accountsForEveryMatchedWord: true,
      },
      {
        value: "audit reports",
        matchedWords: ["audit"],
        accountsForEveryMatchedWord: false,
      },
      {
        value: "review records",
        matchedWords: ["records"],
        accountsForEveryMatchedWord: false,
      },
    ],
    anySingleValueAccountsForEveryMatchedWord: true,
  });
});

test("does not count task filter words as text query words", () => {
  const entries = [
    entry("filtered", {
      tasks: marked([
        { verb: "audit", object: "alpha files" },
        { verb: "review", object: "beta records" },
      ]),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "filtered", {
    text: "records",
    filters: { task: "audit" },
  });

  assert.deepEqual(detail, {
    status: "available",
    id: "filtered",
    fields: [],
  });
});

test("handles ineffective text when an active filter matches", () => {
  const entries = [entry("filtered-empty-text")];
  for (const text of ["", "   ", "---"]) {
    assert.deepEqual(
      explainQueryPhraseFieldBoundaries(entries, "filtered-empty-text", {
        text,
        filters: { kind: "skill" },
      }),
      {
        status: "available",
        id: "filtered-empty-text",
        fields: [],
      },
      `text ${JSON.stringify(text)} should use the filter match without a text-only search`,
    );
  }
});

test("does not count use-case filter words as text query words", () => {
  const entries = [
    entry("filtered-use-case", {
      useCases: marked(["audit alpha files", "review beta records"]),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(
    entries,
    "filtered-use-case",
    { text: "records", filters: { useCase: "audit" } },
  );

  assert.deepEqual(detail, {
    status: "available",
    id: "filtered-use-case",
    fields: [],
  });
});

test("does not count stop-word task filters as text query words", () => {
  const entries = [
    entry("stop-filter", {
      tasks: marked([
        { verb: "audit", object: "the files" },
        { verb: "review", object: "beta records" },
      ]),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "stop-filter", {
    text: "the records",
    filters: { task: "the" },
  });

  assert.deepEqual(detail, {
    status: "available",
    id: "stop-filter",
    fields: [],
  });
});

test("does not count stem-equivalent task filters as extra text words", () => {
  const entries = [
    entry("stem-filter", {
      tasks: marked([
        { verb: "audit", object: "record" },
        { verb: "review", object: "records" },
      ]),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "stem-filter", {
    text: "record",
    filters: { task: "records" },
  });

  assert.deepEqual(detail, {
    status: "available",
    id: "stem-filter",
    fields: [],
  });
});

test("does not count CJK substring filters as extra text words", () => {
  const entries = [
    entry("cjk-filter", {
      useCases: marked(["東京の記録", "東京の地図"]),
    }),
  ];
  const detail = explainQueryPhraseFieldBoundaries(entries, "cjk-filter", {
    text: "東京の記録",
    filters: { useCase: "東京" },
  });

  assert.deepEqual(detail, {
    status: "available",
    id: "cjk-filter",
    fields: [],
  });
});

test("handles mixed-script terms and omits fields when words match only the description", () => {
  const mixed = entry("mixed", {
    useCases: marked(["東京の記録", "資料を整理"], "worked-out"),
  });
  const mixedDetail = explainQueryPhraseFieldBoundaries([mixed], "mixed", {
    text: "東京 資料",
  });
  assert.equal(mixedDetail.status, "available");
  assert.deepEqual(mixedDetail.fields[0]?.values, [
    {
      value: "東京の記録",
      matchedWords: ["東京"],
      accountsForEveryMatchedWord: false,
    },
    {
      value: "資料を整理",
      matchedWords: ["資料"],
      accountsForEveryMatchedWord: false,
    },
  ]);

  const description = entry("description", {
    description: "audit records appear only in this description",
    tasks: marked([{ verb: "review", object: "files" }]),
    useCases: marked(["prepare reports"]),
  });
  const descriptionDetail = explainQueryPhraseFieldBoundaries(
    [description],
    "description",
    { text: "audit records" },
  );
  assert.deepEqual(descriptionDetail, {
    status: "available",
    id: "description",
    fields: [],
  });
});

test("distinguishes missing entries from entries with no matching result", () => {
  const entries = [
    entry("other", { tasks: marked([{ verb: "audit", object: "files" }]) }),
  ];
  assert.deepEqual(
    explainQueryPhraseFieldBoundaries(entries, "missing", { text: "audit" }),
    { status: "unavailable", reason: "missing-id", id: "missing" },
  );
  assert.deepEqual(
    explainQueryPhraseFieldBoundaries(entries, "other", { text: "records" }),
    { status: "unavailable", reason: "not-matched", id: "other" },
  );
});
