import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";

const marked = (value, origin) => ({ value, origin });

function entry({
  id,
  kind,
  tasksOrigin,
  category,
  categoryOrigin,
  provider,
  providerOrigin,
  sources,
  sourcesOrigin,
  tasks,
  omitOptional = false,
}) {
  const value = {
    id,
    name: id,
    kind: marked(kind, kind === "tool" ? "worked-out" : "stated"),
    sources: marked(sources, sourcesOrigin),
    private: false,
    mayBeSaved: true,
  };
  if (!omitOptional) {
    value.tasks = marked(tasks, tasksOrigin);
    value.category = marked(category, categoryOrigin);
    value.provider = marked(provider, providerOrigin);
  }
  return value;
}

test("task wording and field origins survive a complete index entry JSON round trip", () => {
  const entries = [
    entry({
      id: "skill:synthetic/one",
      kind: "skill",
      tasksOrigin: "stated",
      category: "documents-and-files",
      categoryOrigin: "stated",
      provider: "Example Publisher",
      providerOrigin: "stated",
      sources: ["catalog-alpha"],
      sourcesOrigin: "stated",
      tasks: [
        { verb: "convert", object: "a PDF to text" },
        { verb: "convert", object: "a CSV to JSON" },
        { verb: "convert", object: "a PDF to text" },
      ],
    }),
    entry({
      id: "tool:synthetic/two",
      kind: "tool",
      tasksOrigin: "worked-out",
      category: "testing-and-quality",
      categoryOrigin: "worked-out",
      provider: "Example Publisher",
      providerOrigin: "worked-out",
      sources: ["catalog-beta"],
      sourcesOrigin: "worked-out",
      tasks: [
        { verb: "convert", object: "a PDF to text" },
        { verb: "convert", object: "a spreadsheet to JSON" },
      ],
    }),
    entry({
      id: "belt:synthetic/three",
      kind: "belt",
      tasksOrigin: "stated",
      category: "other",
      categoryOrigin: "worked-out",
      provider: "Another Publisher",
      providerOrigin: "stated",
      sources: ["catalog-gamma", "catalog-delta"],
      sourcesOrigin: "stated",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
    }),
    entry({
      id: "skill:synthetic/minimal",
      kind: "skill",
      tasksOrigin: "stated",
      category: "other",
      categoryOrigin: "stated",
      provider: "Unused Publisher",
      providerOrigin: "worked-out",
      sources: ["catalog-epsilon"],
      sourcesOrigin: "worked-out",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      omitOptional: true,
    }),
  ];

  const checked = entries.map(checkIndexEntry);
  const restored = JSON.parse(JSON.stringify(checked)).map(checkIndexEntry);
  assert.deepEqual(restored, checked);

  assert.deepEqual(
    restored.map((item) => item.kind),
    [
      marked("skill", "stated"),
      marked("tool", "worked-out"),
      marked("belt", "stated"),
      marked("skill", "stated"),
    ],
  );
  assert.deepEqual(
    restored.map((item) => item.category),
    [
      marked("documents-and-files", "stated"),
      marked("testing-and-quality", "worked-out"),
      marked("other", "worked-out"),
      undefined,
    ],
  );
  assert.deepEqual(
    restored.map((item) => item.provider),
    [
      marked("Example Publisher", "stated"),
      marked("Example Publisher", "worked-out"),
      marked("Another Publisher", "stated"),
      undefined,
    ],
  );
  assert.deepEqual(
    restored.map((item) => item.sources),
    [
      marked(["catalog-alpha"], "stated"),
      marked(["catalog-beta"], "worked-out"),
      marked(["catalog-gamma", "catalog-delta"], "stated"),
      marked(["catalog-epsilon"], "worked-out"),
    ],
  );
  assert.deepEqual(
    restored.map((item) => item.tasks),
    [
      marked(
        [
          { verb: "convert", object: "a PDF to text" },
          { verb: "convert", object: "a CSV to JSON" },
          { verb: "convert", object: "a PDF to text" },
        ],
        "stated",
      ),
      marked(
        [
          { verb: "convert", object: "a PDF to text" },
          { verb: "convert", object: "a spreadsheet to JSON" },
        ],
        "worked-out",
      ),
      marked([{ verb: "convert", object: "a PDF to text" }], "stated"),
      undefined,
    ],
  );
  assert.deepEqual(
    restored.slice(0, 3).map((item) => item.tasks.value.map(taskText)),
    [
      [
        "convert a PDF to text",
        "convert a CSV to JSON",
        "convert a PDF to text",
      ],
      ["convert a PDF to text", "convert a spreadsheet to JSON"],
      ["convert a PDF to text"],
    ],
  );
});
