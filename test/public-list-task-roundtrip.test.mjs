import assert from "node:assert/strict";
import test from "node:test";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

function beltYaml({ name, tasks, extra = "" }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} belt for offline checks.`,
    "license: CC-BY-4.0",
    ...(tasks === undefined
      ? []
      : tasks.length === 0
        ? ["tasks: []"]
        : ["tasks:", ...tasks.map((task) => `  - ${JSON.stringify(task)}`)]),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${JSON.stringify("0".repeat(40))}`,
    extra,
    "",
  ].join("\n");
}

test("diagnoses task conversion while retaining builder order and valid public entries", () => {
  const files = [
    {
      name: "zulu.yaml",
      text: beltYaml({
        name: "zulu",
        tasks: ["   review   links ", "review images", "review   links"],
      }),
    },
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        tasks: [
          "convert tables (CSV; semicolon-delimited) to JSON: v2",
          "write un résumé en français",
          "check 契約書と請求書の比較 — 100%",
          "审查 文档",
        ],
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({ name: "bravo", tasks: ["write un résumé en français"] }),
    },
    { name: "empty.yaml", text: beltYaml({ name: "empty", tasks: [] }) },
    { name: "no-tasks.yaml", text: beltYaml({ name: "no-tasks" }) },
  ];

  const result = diagnosePublicListTaskRoundtrip(files);
  assert.deepEqual(
    result.entries.map((entry) => entry.name),
    ["alpha", "bravo", "empty", "no-tasks", "zulu"],
  );
  assert.deepEqual(result.entries[0].tasks.value, [
    {
      verb: "convert",
      object: "tables (CSV; semicolon-delimited) to JSON: v2",
    },
    { verb: "write", object: "un résumé en français" },
    { verb: "check", object: "契約書と請求書の比較 — 100%" },
  ]);
  assert.deepEqual(result.entries[1].tasks.value, [
    { verb: "write", object: "un résumé en français" },
  ]);
  assert.deepEqual(result.entries.at(-1).tasks.value, [
    { verb: "review", object: "links" },
    { verb: "review", object: "images" },
    { verb: "review", object: "links" },
  ]);
  assert.equal(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.kind === "task-collapsed" && diagnostic.belt === "bravo",
    ),
    false,
  );
  assert.deepEqual(result.diagnostics, [
    {
      kind: "task-not-converted",
      file: "belts/alpha.yaml",
      belt: "alpha",
      taskIndex: 4,
      task: "审查 文档",
      retainedAs: "source-tag",
    },
    {
      kind: "task-wording-changed",
      file: "belts/zulu.yaml",
      belt: "zulu",
      taskIndex: 1,
      task: "   review   links ",
      converted: "review links",
    },
    {
      kind: "task-wording-changed",
      file: "belts/zulu.yaml",
      belt: "zulu",
      taskIndex: 3,
      task: "review   links",
      converted: "review links",
    },
  ]);
});

test("reports invalid public licenses as rejected files and keeps valid belts", () => {
  const base = beltYaml({ name: "invalid-license", tasks: ["audit reports"] });
  const noLicense = beltYaml({
    name: "missing-license",
    tasks: ["audit reports"],
  }).replace("license: CC-BY-4.0\n", "");
  const result = diagnosePublicListTaskRoundtrip([
    { name: "invalid-license.yaml", text: base.replace("CC-BY-4.0", "MIT") },
    { name: "missing-license.yaml", text: noLicense },
    {
      name: "valid.yaml",
      text: beltYaml({ name: "valid", tasks: ["audit reports"] }),
    },
  ]);

  assert.deepEqual(
    result.entries.map((entry) => entry.name),
    ["valid"],
  );
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.kind, diagnostic.file]),
    [
      ["file-rejected", "belts/invalid-license.yaml"],
      ["file-rejected", "belts/missing-license.yaml"],
    ],
  );
  assert.match(result.diagnostics[0].messages[0], /CC-BY-4\.0/);
  assert.match(result.diagnostics[1].messages[0], /CC-BY-4\.0/);
});

test("reports rejected belt files separately from task metadata conversion", () => {
  const result = diagnosePublicListTaskRoundtrip([
    {
      name: "broken.yaml",
      text: beltYaml({ name: "another-name", tasks: ["audit reports"] }),
    },
    {
      name: "valid.yaml",
      text: beltYaml({ name: "valid", tasks: ["audit reports"] }),
    },
  ]);

  assert.deepEqual(
    result.entries.map((entry) => entry.name),
    ["valid"],
  );
  assert.deepEqual(result.diagnostics, [
    {
      kind: "file-rejected",
      file: "belts/broken.yaml",
      messages: ['Belt name "another-name" does not match file name "broken".'],
    },
  ]);
});
