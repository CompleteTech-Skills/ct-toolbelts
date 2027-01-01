import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { reviewIndexTaskUseCaseOverlap } from "../packages/core/src/index-task-use-case-overlap.ts";

const entry = (id, fields = {}) => ({
  id,
  name: id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...fields,
});

test("reports exact and case or whitespace overlaps with source positions and origins", () => {
  const result = reviewIndexTaskUseCaseOverlap([
    entry("one", {
      tasks: {
        value: [
          { verb: "convert", object: "a PDF" },
          { verb: "convert", object: "a PDF" },
          { verb: "search", object: "   project files " },
        ],
        origin: "worked-out",
      },
      useCases: {
        value: ["convert a PDF", " CONVERT   A pdf ", "search project files"],
        origin: "stated",
      },
    }),
  ]);

  assert.deepEqual(result, [
    {
      entryId: "one",
      name: "one",
      overlaps: [
        {
          classification: "exact",
          normalizedPhrase: "convert a pdf",
          taskOccurrences: [
            { phrase: "convert a PDF", position: 0, origin: "worked-out" },
            { phrase: "convert a PDF", position: 1, origin: "worked-out" },
          ],
          useCaseOccurrences: [
            { phrase: "convert a PDF", position: 0, origin: "stated" },
          ],
        },
        {
          classification: "case-or-whitespace",
          normalizedPhrase: "convert a pdf",
          taskOccurrences: [
            { phrase: "convert a PDF", position: 0, origin: "worked-out" },
            { phrase: "convert a PDF", position: 1, origin: "worked-out" },
          ],
          useCaseOccurrences: [
            { phrase: " CONVERT   A pdf ", position: 1, origin: "stated" },
          ],
        },
        {
          classification: "case-or-whitespace",
          normalizedPhrase: "search project files",
          taskOccurrences: [
            {
              phrase: "search    project files ",
              position: 2,
              origin: "worked-out",
            },
          ],
          useCaseOccurrences: [
            { phrase: "search project files", position: 2, origin: "stated" },
          ],
        },
      ],
    },
  ]);
});

test("keeps missing fields and unrelated entries separate", () => {
  const result = reviewIndexTaskUseCaseOverlap([
    entry("missing"),
    entry("task-only", {
      tasks: { value: [{ verb: "read", object: "files" }], origin: "stated" },
    }),
    entry("left", {
      tasks: { value: [{ verb: "read", object: "files" }], origin: "stated" },
    }),
    entry("right", {
      useCases: { value: ["read files"], origin: "worked-out" },
    }),
  ]);
  assert.deepEqual(result, []);
});

test("validates entries and preserves overlap wording through an entry round trip", () => {
  const original = entry("round-trip", {
    tasks: {
      value: [{ verb: "make", object: " a report" }],
      origin: "stated",
    },
    useCases: { value: ["make a report"], origin: "worked-out" },
  });
  const roundTripped = checkIndexEntry(JSON.parse(JSON.stringify(original)));
  assert.deepEqual(roundTripped, original);
  assert.deepEqual(
    reviewIndexTaskUseCaseOverlap([roundTripped])[0].overlaps[0],
    {
      classification: "case-or-whitespace",
      normalizedPhrase: "make a report",
      taskOccurrences: [
        { phrase: "make  a report", position: 0, origin: "stated" },
      ],
      useCaseOccurrences: [
        { phrase: "make a report", position: 0, origin: "worked-out" },
      ],
    },
  );
});

test("rejects missing fields in malformed entries and sparse input arrays", () => {
  assert.throws(
    () => reviewIndexTaskUseCaseOverlap([{}]),
    /entry\.id is required/,
  );
  const sparse = [];
  sparse[1] = entry("one");
  assert.throws(
    () => reviewIndexTaskUseCaseOverlap(sparse),
    /listings\[0\] is missing/,
  );
});
