import assert from "node:assert/strict";
import test from "node:test";
import { queryConversionDirectionEvidence } from "../packages/core/src/query-conversion-direction-evidence.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "convert PDF to text",
    description: overrides.description,
    kind: marked("tool"),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    sources: marked(["fixture"]),
    private: false,
    mayBeSaved: true,
  };
}

function hit(id, matched) {
  return { id, line: id, matched };
}

test("keeps opposing conversions with identical words directionally distinct", () => {
  const forward = entry("forward", {
    tasks: marked([{ verb: "convert", object: "PDF to text" }]),
  });
  const reverse = entry("reverse", {
    tasks: marked([{ verb: "convert", object: "text to PDF" }], "worked-out"),
  });
  const result = queryConversionDirectionEvidence([forward, reverse], {
    hits: [
      hit("forward", [
        { field: "task", word: "convert" },
        { field: "task", word: "PDF" },
        { field: "task", word: "text" },
      ]),
      hit("reverse", [
        { field: "task", word: "convert" },
        { field: "task", word: "PDF" },
        { field: "task", word: "text" },
      ]),
    ],
    total: 2,
    hidden: { total: 0, best: [] },
  });

  assert.deepEqual(result, [
    {
      id: "forward",
      nameWords: [],
      descriptionWords: [],
      tasks: {
        origin: "stated",
        value: [{ verb: "convert", object: "PDF to text" }],
      },
    },
    {
      id: "reverse",
      nameWords: [],
      descriptionWords: [],
      tasks: {
        origin: "worked-out",
        value: [{ verb: "convert", object: "text to PDF" }],
      },
    },
  ]);
});

test("keeps multiple matching tasks in entry order and preserves each task wording", () => {
  const record = entry("multi", {
    tasks: marked([
      { verb: "convert", object: "PDF to text" },
      { verb: "convert", object: "text to PDF" },
      { verb: "convert", object: "images to text" },
    ]),
  });
  const result = queryConversionDirectionEvidence([record], {
    hits: [hit("multi", [{ field: "task", word: "text" }])],
    total: 1,
    hidden: { total: 0, best: [] },
  });

  assert.deepEqual(result[0].tasks, {
    origin: "stated",
    value: [
      { verb: "convert", object: "PDF to text" },
      { verb: "convert", object: "text to PDF" },
      { verb: "convert", object: "images to text" },
    ],
  });
});

test("keeps name and description evidence separate from task matches", () => {
  const record = entry("partial", {
    name: "convert PDF",
    description: "to text",
    tasks: marked([{ verb: "convert", object: "PDF to text" }], "worked-out"),
  });
  const result = queryConversionDirectionEvidence([record], {
    hits: [
      hit("partial", [
        { field: "name", word: "PDF" },
        { field: "description", word: "text" },
        { field: "task", word: "convert" },
      ]),
    ],
    total: 1,
    hidden: { total: 0, best: [] },
  });

  assert.deepEqual(result[0], {
    id: "partial",
    nameWords: ["PDF"],
    descriptionWords: ["text"],
    tasks: {
      origin: "worked-out",
      value: [{ verb: "convert", object: "PDF to text" }],
    },
  });
});

test("returns no task evidence for entries without tasks", () => {
  const result = queryConversionDirectionEvidence([entry("none")], {
    hits: [hit("none", [{ field: "name", word: "PDF" }])],
    total: 1,
    hidden: { total: 0, best: [] },
  });

  assert.deepEqual(result, [
    { id: "none", nameWords: ["PDF"], descriptionWords: [] },
  ]);
});
