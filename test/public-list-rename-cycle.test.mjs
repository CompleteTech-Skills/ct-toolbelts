import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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
const REPO = "github.com/example-org/rename-cycle-skills";

function beltYaml(name, payload) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${payload.version}`,
    `description: ${payload.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${payload.task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${payload.skill}`,
    `    repo: ${REPO}`,
    `    path: skills/${payload.skill}`,
    `    commit: ${payload.commit}`,
    "",
  ].join("\n");
}

function sha256(text) {
  return createHash("sha256")
    .update(text.replace(/\r\n/g, "\n"), "utf8")
    .digest("hex");
}

function entryByFile(list, file) {
  const entry = list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected list entry for ${file}`);
  return entry;
}

function searchNames(entries, task) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", task },
  });
  const names = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => names.get(hit.id)).sort();
}

const NAMES = ["alpha", "bravo", "charlie"];

const ORIGINAL_PAYLOADS = {
  alpha: {
    version: "1.0.0",
    description: "Audit dependency manifests for drift.",
    task: "audit dependency manifests",
    skill: "manifest-audit",
    commit: COMMIT_A,
  },
  bravo: {
    version: "2.3.1",
    description: "Prepare changelog and release notes.",
    task: "prepare release notes",
    skill: "release-notes",
    commit: COMMIT_B,
  },
  charlie: {
    version: "3.5.0",
    description: "Review accessibility audit reports.",
    task: "review accessibility reports",
    skill: "accessibility-review",
    commit: COMMIT_C,
  },
};

// Rotate payloads across the unchanged set of three names and filenames:
// alpha -> bravo, bravo -> charlie, charlie -> alpha.
const ROTATED_PAYLOADS = {
  alpha: ORIGINAL_PAYLOADS.charlie,
  bravo: ORIGINAL_PAYLOADS.alpha,
  charlie: ORIGINAL_PAYLOADS.bravo,
};

test("public list handles a coordinated three-belt rename cycle", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-rename-cycle-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);

  async function writeBelts(payloads) {
    const texts = new Map();
    for (const name of NAMES) {
      const text = beltYaml(name, payloads[name]);
      await writeFile(path.join(beltsFolder, `${name}.yaml`), text, "utf8");
      texts.set(name, text);
    }
    return texts;
  }

  await writeBelts(ORIGINAL_PAYLOADS);
  const initialFiles = await readBeltFolder(beltsFolder);
  const initial = buildBeltList(initialFiles);
  assert.equal(initial.ok, true);
  assert.equal(initial.list.belts.length, 3);
  assert.equal(isListCurrent(initial.text, initial.text), true);

  const initialSearchEntries = parsePublicBeltList(initial.text);
  for (const name of NAMES) {
    assert.deepEqual(
      searchNames(initialSearchEntries, ORIGINAL_PAYLOADS[name].task),
      [name],
    );
  }

  const rotatedTexts = await writeBelts(ROTATED_PAYLOADS);
  const rotatedFiles = await readBeltFolder(beltsFolder);
  const rebuilt = buildBeltList(rotatedFiles);
  assert.equal(rebuilt.ok, true);
  assert.equal(rebuilt.list.belts.length, 3);

  assert.deepEqual(
    rebuilt.list.belts.map((entry) => entry.file),
    initial.list.belts.map((entry) => entry.file),
  );
  assert.equal(isListCurrent(initial.text, rebuilt.text), false);

  for (const name of NAMES) {
    const file = `belts/${name}.yaml`;
    const before = entryByFile(initial.list, file);
    const after = entryByFile(rebuilt.list, file);
    const payload = ROTATED_PAYLOADS[name];
    const expectedText = rotatedTexts.get(name);

    assert.equal(after.file, file);
    assert.equal(after.sha256, sha256(expectedText));
    assert.notEqual(after.sha256, before.sha256);
    assert.deepEqual(after.belt, {
      format_version: 1,
      name,
      version: payload.version,
      description: payload.description,
      license: "CC-BY-4.0",
      tasks: [payload.task],
      category: "testing-and-quality",
      items: [
        {
          kind: "skill",
          name: payload.skill,
          repo: REPO,
          path: `skills/${payload.skill}`,
          commit: payload.commit,
        },
      ],
    });
  }

  const rebuiltSearchEntries = parsePublicBeltList(rebuilt.text);
  assert.deepEqual(
    searchNames(rebuiltSearchEntries, ORIGINAL_PAYLOADS.alpha.task),
    ["bravo"],
  );
  assert.deepEqual(
    searchNames(rebuiltSearchEntries, ORIGINAL_PAYLOADS.bravo.task),
    ["charlie"],
  );
  assert.deepEqual(
    searchNames(rebuiltSearchEntries, ORIGINAL_PAYLOADS.charlie.task),
    ["alpha"],
  );

  // Rebuilding with a different input order produces the exact same list.
  const reorderedFiles = [rotatedFiles[2], rotatedFiles[0], rotatedFiles[1]];
  const reordered = buildBeltList(reorderedFiles);
  assert.equal(reordered.ok, true);
  assert.equal(reordered.text, rebuilt.text);
  assert.deepEqual(reordered.list, rebuilt.list);
  assert.equal(isListCurrent(rebuilt.text, reordered.text), true);
  assert.equal(isListCurrent(initial.text, reordered.text), false);

  // An incomplete rename (mismatched belt name and filename) fails cleanly.
  const incompleteFolder = path.join(root, "incomplete-belts");
  await mkdir(incompleteFolder);
  await writeFile(
    path.join(incompleteFolder, "alpha.yaml"),
    beltYaml("bravo", ORIGINAL_PAYLOADS.alpha),
    "utf8",
  );
  await writeFile(
    path.join(incompleteFolder, "bravo.yaml"),
    beltYaml("charlie", ORIGINAL_PAYLOADS.bravo),
    "utf8",
  );
  await writeFile(
    path.join(incompleteFolder, "charlie.yaml"),
    beltYaml("charlie", ORIGINAL_PAYLOADS.charlie),
    "utf8",
  );

  const incomplete = buildBeltList(await readBeltFolder(incompleteFolder));
  assert.equal(incomplete.ok, false);
  assert.equal("list" in incomplete, false);
  assert.equal("text" in incomplete, false);
  assert.equal(incomplete.problems.length, 2);
  assert.deepEqual(
    incomplete.problems.map((problem) => problem.file),
    ["belts/alpha.yaml", "belts/bravo.yaml"],
  );
  assert.match(
    incomplete.problems[0].message,
    /Belt name "bravo" does not match file name "alpha"/,
  );
  assert.match(
    incomplete.problems[1].message,
    /Belt name "charlie" does not match file name "bravo"/,
  );
});
