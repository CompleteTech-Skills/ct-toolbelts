import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

const skill = {
  kind: "skill",
  name: "sample",
  repo: "github.com/example-org/sample-skills",
  path: "skills/sample",
  commit: "a".repeat(40),
};

function file(name, tasks, items = [skill]) {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version: "1.0.0",
      description: "Offline checks.",
      license: "CC-BY-4.0",
      tasks,
      category: "testing-and-quality",
      items,
    }),
  };
}

function build(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built;
}

// Use the former one-label conversion as an independent reference for each
// position, including labels that produce neither a task nor a source tag.
function compareWithIsolatedConversions(input) {
  const built = build([input]);
  const [record] = built.list.belts;
  const { belt } = record;
  const tasks = [];
  const tags = [];
  const diagnostics = [];
  for (const [index, task] of belt.tasks.entries()) {
    const [single] = parsePublicBeltList(
      JSON.stringify({
        list_version: 1,
        belts: [{ ...record, belt: { ...belt, tasks: [task] } }],
      }),
    );
    const position = {
      file: record.file,
      belt: belt.name,
      taskIndex: index + 1,
      task,
    };
    if (single.tasks) {
      const [parsed] = single.tasks.value;
      tasks.push(parsed);
      const converted = taskText(parsed);
      if (converted !== task) {
        diagnostics.push({
          kind: "task-wording-changed",
          ...position,
          converted,
        });
      }
    } else if (single.sourceTags) {
      tags.push(...single.sourceTags);
      diagnostics.push({
        kind: "task-not-converted",
        ...position,
        retainedAs: "source-tag",
      });
    }
  }

  const result = diagnosePublicListTaskRoundtrip([input]);
  assert.deepEqual(result.entries, parsePublicBeltList(built.text));
  assert.deepEqual(result.entries[0].tasks.value, tasks);
  assert.deepEqual(result.entries[0].sourceTags, tags);
  assert.deepEqual(result.diagnostics, diagnostics);
  return result;
}

test("mixed labels retain their original positions and exact wording", () => {
  const result = compareWithIsolatedConversions(
    file("mixed", [
      "review links",
      "  Audit logs ",
      " \t ",
      " review\tlinks ",
      "审查 文档",
      "review\u00a0links",
      "list release  notes",
      "triage",
      "  list  release  notes\n",
      "review   links",
    ]),
  );
  assert.deepEqual(result.entries[0].sourceTags, [
    "  Audit logs ",
    "审查 文档",
    "triage",
  ]);
  assert.deepEqual(
    result.diagnostics.map(({ taskIndex, converted }) => [
      taskIndex,
      converted,
    ]),
    [
      [2, undefined],
      [4, "review links"],
      [5, undefined],
      [6, "review links"],
      [8, undefined],
      [9, "list release  notes"],
      [10, "review links"],
    ],
  );
});

test("all 20 positions agree with isolated conversions on 50 servers of 50 tools", () => {
  const tools = Array.from({ length: 50 }, (_, i) => ({
    name: `t${i}`,
    fingerprint: `sha256:${"a".repeat(64)}`,
  }));
  const items = Array.from({ length: 50 }, (_, i) => ({
    kind: "tool",
    server: `s${i}`,
    package: "npm:sample@1.0.0",
    tools,
  }));
  const tasks = Array.from({ length: 10 }, (_, i) => [
    `Label ${i}`,
    `check${" ".repeat(i + 1)}reports`,
  ]).flat();
  compareWithIsolatedConversions(file("full", tasks, items));
});

test("the converter serializes each complete belt for validation only once", (t) => {
  const files = [
    file("zulu", ["check links", "Audit", "check  links"]),
    file("alpha", ["triage", "check pages"]),
  ];
  const stringify = t.mock.method(JSON, "stringify");
  const result = diagnosePublicListTaskRoundtrip(files);
  stringify.mock.restore();
  assert.equal(result.entries.length, 2);
  const belts = stringify.mock.calls
    .map(({ arguments: [value] }) => value)
    .filter((value) => value?.format_version === 1);
  assert.deepEqual(
    belts.map(({ name, tasks }) => [name, tasks.length]),
    [
      ["alpha", 2],
      ["zulu", 3],
    ],
  );
});

test("a conversion error rejects only its file and leaves both neighbours searchable", () => {
  const alpha = file("alpha", ["  review   links", "Triage"]);
  // The belt counts code points, but index tags are limited to 120 UTF-16 units.
  const middle = file("middle", [
    " write   drafts",
    "Unlisted",
    `write ${"😀".repeat(80)}`,
  ]);
  const zulu = file("zulu", ["Archives", "scan\timages"]);
  const files = [zulu, middle, alpha];
  const message =
    "sourceTags[1] must be a non-empty string of at most 120 characters";
  const all = build(files);
  assert.throws(() => parsePublicBeltList(all.text), { message });

  const result = diagnosePublicListTaskRoundtrip(files);
  const usable = parsePublicBeltList(build([zulu, alpha]).text);
  assert.deepEqual(result.entries, usable);
  assert.deepEqual(
    result.entries.map(({ name }) => name),
    ["alpha", "zulu"],
  );
  assert.deepEqual(result.diagnostics, [
    {
      kind: "task-wording-changed",
      file: "belts/alpha.yaml",
      belt: "alpha",
      taskIndex: 1,
      task: "  review   links",
      converted: "review links",
    },
    {
      kind: "task-not-converted",
      file: "belts/alpha.yaml",
      belt: "alpha",
      taskIndex: 2,
      task: "Triage",
      retainedAs: "source-tag",
    },
    { kind: "file-rejected", file: "belts/middle.yaml", messages: [message] },
    {
      kind: "task-not-converted",
      file: "belts/zulu.yaml",
      belt: "zulu",
      taskIndex: 1,
      task: "Archives",
      retainedAs: "source-tag",
    },
    {
      kind: "task-wording-changed",
      file: "belts/zulu.yaml",
      belt: "zulu",
      taskIndex: 2,
      task: "scan\timages",
      converted: "scan images",
    },
  ]);
  for (const [query, expected] of [
    [{ filters: { task: "review links" } }, [usable[0].id]],
    [{ text: "Archives" }, [usable[1].id]],
    [{ filters: { task: "Archives" } }, []],
    [{ text: "Unlisted" }, []],
  ]) {
    const actual = searchIndex(result.entries, query);
    assert.deepEqual(actual, searchIndex(usable, query));
    assert.deepEqual(
      actual.hits.map((hit) => hit.id),
      expected,
    );
  }
});

test("duplicate filenames reject the list before any task diagnostics", () => {
  const files = [
    file("same", ["  check   links"]),
    file("other", ["Raw"]),
    file("same", ["triage"]),
  ];
  const built = buildBeltList(files);
  assert.equal(built.ok, false);
  assert.deepEqual(diagnosePublicListTaskRoundtrip(files), {
    entries: [],
    diagnostics: [
      {
        kind: "list-rejected",
        messages: built.problems.map(
          ({ file, message }) => `${file}: ${message}`,
        ),
      },
    ],
  });
});
