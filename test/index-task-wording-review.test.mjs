import assert from "node:assert/strict";
import test from "node:test";
import { reviewIndexTaskWording } from "../packages/core/src/index-task-wording-review.ts";

const entry = (id, tasks, overrides = {}) => ({
  id,
  name: id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...(tasks === undefined ? {} : { tasks }),
  ...overrides,
});

test("groups identical displayed phrases and counts repeated references to one split", () => {
  const result = reviewIndexTaskWording([
    entry("one", {
      value: [{ verb: "look", object: "up files" }],
      origin: "stated",
    }),
    entry(
      "two",
      { value: [{ verb: "look", object: "up files" }], origin: "worked-out" },
      {
        kind: { value: "tool", origin: "stated" },
        sources: { value: ["catalog-a", "catalog-b"], origin: "stated" },
      },
    ),
    entry("three", {
      value: [{ verb: "look", object: "up files" }],
      origin: "worked-out",
    }),
  ]);

  assert.deepEqual(result, [
    {
      phrase: "look up files",
      splits: [
        {
          verb: "look",
          object: "up files",
          referenceCount: 3,
          examples: [
            {
              id: "one",
              name: "one",
              kind: "skill",
              origin: "stated",
              sources: ["synthetic"],
            },
            {
              id: "two",
              name: "two",
              kind: "tool",
              origin: "worked-out",
              sources: ["catalog-a", "catalog-b"],
            },
            {
              id: "three",
              name: "three",
              kind: "skill",
              origin: "worked-out",
              sources: ["synthetic"],
            },
          ],
        },
      ],
    },
  ]);
});

test("preserves punctuation, multiword objects, and multilingual wording verbatim", () => {
  const entries = [
    entry("punctuation", {
      value: [{ verb: "convert", object: "a PDF, then save it!" }],
      origin: "stated",
    }),
    entry("phrasal", {
      value: [{ verb: "back", object: "up all user data" }],
      origin: "stated",
    }),
    entry("multilingual", {
      value: [{ verb: "organize", object: "日本語の資料" }],
      origin: "worked-out",
    }),
  ];

  const result = reviewIndexTaskWording(entries);
  assert.deepEqual(
    result.map(({ phrase }) => phrase),
    [
      "back up all user data",
      "convert a PDF, then save it!",
      "organize 日本語の資料",
    ],
  );
  assert.deepEqual(result[1].splits[0], {
    verb: "convert",
    object: "a PDF, then save it!",
    referenceCount: 1,
    examples: [
      {
        id: "punctuation",
        name: "punctuation",
        kind: "skill",
        origin: "stated",
        sources: ["synthetic"],
      },
    ],
  });
});

test("returns no groups for entries without tasks and an empty input", () => {
  assert.deepEqual(reviewIndexTaskWording([entry("none", undefined)]), []);
  assert.deepEqual(reviewIndexTaskWording([]), []);
});

test("validates entries and rejects sparse input", () => {
  assert.throws(
    () =>
      reviewIndexTaskWording([
        entry("bad", {
          value: [{ verb: "LOOK", object: "files" }],
          origin: "stated",
        }),
      ]),
    /verb/,
  );
  const sparse = [entry("one", undefined), , entry("two", undefined)];
  assert.throws(
    () => reviewIndexTaskWording(sparse),
    /listings\[1\] is missing/,
  );
});
