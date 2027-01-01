import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "00112233445566778899aabbccddeeff00112233";

function beltYaml({ name, version, description, tasks, skill, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${skill}`,
    "    repo: github.com/example-org/rename-fixtures",
    `    path: skills/${skill}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function belt(name, description, tasks, skill, commit) {
  return {
    name,
    version: "1.4.2",
    description,
    tasks,
    skill,
    commit,
  };
}

function searchNames(entries, task) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", task },
  });
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

test("renamed public belt rebuilds to a searchable identity and permits old-name reuse", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-search-after-rename-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  const original = belt(
    "alpha",
    "Review docs and validate release manifests.",
    ["review shared docs", "validate release manifests"],
    "release-review",
    COMMIT_A,
  );
  const companion = belt(
    "bravo",
    "Review docs and check accessibility reports.",
    ["review shared docs", "check accessibility reports"],
    "accessibility-check",
    COMMIT_B,
  );

  await writeFile(path.join(beltsFolder, "alpha.yaml"), beltYaml(original));
  await writeFile(path.join(beltsFolder, "bravo.yaml"), beltYaml(companion));
  const initial = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(initial.ok, true);
  assert.deepEqual(
    searchNames(parsePublicBeltList(initial.text), "review shared docs"),
    ["alpha", "bravo"],
  );

  const committedIndex = path.join(root, "fixture-index.json");
  await writeFile(committedIndex, initial.text, "utf8");

  const renamed = belt(
    "gamma",
    original.description,
    original.tasks,
    original.skill,
    original.commit,
  );
  await rename(
    path.join(beltsFolder, "alpha.yaml"),
    path.join(beltsFolder, "gamma.yaml"),
  );
  await writeFile(path.join(beltsFolder, "gamma.yaml"), beltYaml(renamed));

  const afterRename = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(afterRename.ok, true);
  assert.equal(
    isListCurrent(await readFile(committedIndex, "utf8"), afterRename.text),
    false,
  );

  const renamedBelt = afterRename.list.belts.find(
    (entry) => entry.belt.name === "gamma",
  );
  assert.ok(renamedBelt);
  assert.equal(renamedBelt.file, "belts/gamma.yaml");
  assert.equal(renamedBelt.belt.version, original.version);
  assert.deepEqual(renamedBelt.belt.items, [
    {
      kind: "skill",
      name: original.skill,
      repo: "github.com/example-org/rename-fixtures",
      path: `skills/${original.skill}`,
      commit: original.commit,
    },
  ]);

  const renamedEntries = parsePublicBeltList(afterRename.text);
  assert.equal(
    renamedEntries.some((entry) => entry.name === "alpha"),
    false,
  );
  assert.deepEqual(searchNames(renamedEntries, "validate release manifests"), [
    "gamma",
  ]);
  assert.deepEqual(searchNames(renamedEntries, "check accessibility reports"), [
    "bravo",
  ]);

  const reused = belt(
    "alpha",
    "Prepare deployment checklists.",
    ["prepare deployment checklists"],
    "deployment-prep",
    COMMIT_C,
  );
  await writeFile(path.join(beltsFolder, "alpha.yaml"), beltYaml(reused));
  const finalList = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(finalList.ok, true);
  const finalEntries = parsePublicBeltList(finalList.text);

  assert.deepEqual(searchNames(finalEntries, "validate release manifests"), [
    "gamma",
  ]);
  assert.deepEqual(searchNames(finalEntries, "check accessibility reports"), [
    "bravo",
  ]);
  assert.deepEqual(searchNames(finalEntries, "prepare deployment checklists"), [
    "alpha",
  ]);
  assert.deepEqual(searchNames(finalEntries, "review shared docs"), [
    "bravo",
    "gamma",
  ]);
});
