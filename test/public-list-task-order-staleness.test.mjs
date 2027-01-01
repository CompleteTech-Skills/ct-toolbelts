import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({ name, tasks, description, category }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function entryByFile(list, file) {
  const entry = list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected public list entry for ${file}`);
  return entry;
}

async function build(folder) {
  const result = buildBeltList(await readBeltFolder(folder));
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

test("reordering public belt tasks is stale, retained, and consumable from the rebuilt list", async (t) => {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "public-list-task-order-staleness-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const belts = path.join(root, "belts");
  await mkdir(belts);

  const authoredTasks = [
    "review security findings",
    "review security",
    "publish review summary",
  ];
  const fixtures = new Map([
    [
      "alpha.yaml",
      beltYaml({
        name: "alpha",
        tasks: authoredTasks,
        description: "Synthetic security review belt.",
        category: "testing-and-quality",
      }),
    ],
    [
      "bravo.yaml",
      beltYaml({
        name: "bravo",
        tasks: ["format project documents"],
        description: "Synthetic document formatting belt.",
        category: "documents-and-files",
      }),
    ],
    [
      "charlie.yaml",
      beltYaml({
        name: "charlie",
        tasks: ["audit release packages"],
        description: "Synthetic package auditing belt.",
        category: "testing-and-quality",
      }),
    ],
  ]);
  for (const [name, text] of fixtures) {
    await writeFile(path.join(belts, name), text, "utf8");
  }

  const baseline = await build(belts);
  const committedPath = path.join(root, "public-list.json");
  await writeFile(committedPath, baseline.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");
  assert.equal(isListCurrent(committedText, baseline.text), true);
  const baselineAlpha = entryByFile(baseline.list, "belts/alpha.yaml");

  const reorderedTasks = [
    "publish review summary",
    "review security",
    "review security findings",
  ];
  assert.deepEqual(
    [...reorderedTasks].sort(),
    [...authoredTasks].sort(),
    "the revision changes task order without adding or removing words",
  );
  await writeFile(
    path.join(belts, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      tasks: reorderedTasks,
      description: "Synthetic security review belt.",
      category: "testing-and-quality",
    }),
    "utf8",
  );

  const rebuilt = await build(belts);
  assert.equal(isListCurrent(committedText, rebuilt.text), false);
  assert.equal(isListCurrent(rebuilt.text, rebuilt.text), true);
  const rebuiltAlpha = entryByFile(rebuilt.list, "belts/alpha.yaml");
  assert.notEqual(rebuiltAlpha.sha256, baselineAlpha.sha256);
  assert.deepEqual(rebuiltAlpha.belt.tasks, reorderedTasks);
  for (const file of ["belts/bravo.yaml", "belts/charlie.yaml"]) {
    assert.deepEqual(
      entryByFile(rebuilt.list, file),
      entryByFile(baseline.list, file),
      `${file} remains byte-for-byte equivalent in the public list`,
    );
  }

  // The existing consumer recovers authored task sequence from the rebuilt
  // serialized list alone; it does not need to reopen any source belt file.
  const consumed = parsePublicBeltList(rebuilt.text);
  const consumedAlpha = consumed.find((entry) => entry.name === "alpha");
  assert.ok(consumedAlpha);
  assert.deepEqual(
    consumedAlpha.tasks.value.map(({ verb, object }) => `${verb} ${object}`),
    reorderedTasks,
  );

  const secondRebuild = await build(belts);
  assert.equal(secondRebuild.text, rebuilt.text);
  assert.deepEqual(secondRebuild.list, rebuilt.list);

  // Mapping key order affects the documented source digest, while the builder
  // emits the same canonical belt field order and values.
  const reversedMapping = [
    "items:",
    "  - commit: " + COMMIT,
    "    path: skills/alpha",
    "    repo: github.com/example-org/sample-skills",
    "    name: alpha-skill",
    "    kind: skill",
    "category: testing-and-quality",
    "tasks:",
    ...reorderedTasks.map((task) => `  - ${task}`),
    "license: CC-BY-4.0",
    "description: Synthetic security review belt.",
    "version: 1.0.0",
    "name: alpha",
    "format_version: 1",
    "",
  ].join("\n");
  await writeFile(path.join(belts, "alpha.yaml"), reversedMapping, "utf8");
  const mappingRebuild = await build(belts);
  const mappingAlpha = entryByFile(mappingRebuild.list, "belts/alpha.yaml");
  assert.notEqual(mappingAlpha.sha256, rebuiltAlpha.sha256);
  assert.deepEqual(mappingAlpha.belt, rebuiltAlpha.belt);
  assert.deepEqual(Object.keys(mappingAlpha.belt), [
    "format_version",
    "name",
    "version",
    "description",
    "license",
    "tasks",
    "category",
    "items",
  ]);
});
