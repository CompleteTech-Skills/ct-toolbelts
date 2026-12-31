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
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const REPO = "github.com/example-org/shared-skills";
const SHARED_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ROOT_COMMIT = "123456789abcdef0123456789abcdef012345678";
const NESTED_COMMIT = "23456789abcdef0123456789abcdef0123456789";
const NESTED_COMMIT_NEXT = "3456789abcdef0123456789abcdef0123456789a";

function beltYaml(name, task, items) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} fixture for repeated skills from one repository.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${REPO}`,
      `    path: ${item.path}`,
      `    commit: ${item.commit}`,
    ]),
    "",
  ].join("\n");
}

function publicMatches(entries) {
  return entries.map((entry) => ({
    candidate: { source: "public", entry },
    covers: true,
    matched: [],
    missing: [],
  }));
}

function resolveAll(entries, listText) {
  return publicMatches(entries).map((match) => {
    const resolved = resolveBeltMatch({ match, publicList: listText });
    assert.equal(resolved.status, "resolved");
    return resolved;
  });
}

test("public list preserves repeated same-repository skills across belt folders", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-folder-multiplicity-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const shared = {
    name: "shared-pin",
    path: "skills/shared-pin",
    commit: SHARED_COMMIT,
  };
  const originals = new Map([
    [
      "alpha.yaml",
      beltYaml("alpha", "audit repository changes", [
        shared,
        { name: "reviewer", path: "reviewer", commit: ROOT_COMMIT },
      ]),
    ],
    [
      "bravo.yaml",
      beltYaml("bravo", "review code changes", [
        shared,
        { name: "reviewer", path: "skills/reviewer", commit: NESTED_COMMIT },
      ]),
    ],
    [
      "charlie.yaml",
      beltYaml("charlie", "inspect release changes", [
        shared,
        {
          name: "reviewer",
          path: "skills/reviewer",
          commit: NESTED_COMMIT_NEXT,
        },
      ]),
    ],
  ]);
  for (const [name, text] of originals) {
    await writeFile(path.join(beltsFolder, name), text, "utf8");
  }

  const baseline = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(baseline.ok, true);
  const baselineEntries = parsePublicBeltList(baseline.text);
  assert.deepEqual(
    baselineEntries.map((entry) => entry.name),
    ["alpha", "bravo", "charlie"],
  );
  const baselineResolved = resolveAll(baselineEntries, baseline.text);
  assert.deepEqual(
    baselineResolved.map(({ belt }) => belt.items),
    [...originals.values()].map((text) => {
      const parsed = readBelt(text, "portable");
      assert.equal(parsed.ok, true);
      return parsed.belt.items;
    }),
  );
  assert.deepEqual(
    baselineResolved.map(({ belt }) => belt.items[1].path),
    ["reviewer", "skills/reviewer", "skills/reviewer"],
  );
  assert.deepEqual(
    baselineResolved.map(({ belt }) => belt.items[1].commit),
    [ROOT_COMMIT, NESTED_COMMIT, NESTED_COMMIT_NEXT],
  );

  const movedFiles = new Map(originals);
  movedFiles.set(
    "alpha.yaml",
    originals
      .get("alpha.yaml")
      .replace("    path: reviewer\n", "    path: skills/renamed-reviewer\n"),
  );
  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    movedFiles.get("alpha.yaml"),
    "utf8",
  );
  const moved = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(moved.ok, true);
  assert.equal(isListCurrent(baseline.text, moved.text), false);

  const baselineByFile = new Map(
    baseline.list.belts.map((entry) => [entry.file, entry]),
  );
  for (const entry of moved.list.belts) {
    if (entry.file === "belts/alpha.yaml") {
      assert.notEqual(entry.sha256, baselineByFile.get(entry.file).sha256);
      assert.equal(entry.belt.items[1].path, "skills/renamed-reviewer");
    } else {
      assert.deepEqual(entry, baselineByFile.get(entry.file));
    }
  }
  const movedEntries = parsePublicBeltList(moved.text);
  const movedResolved = resolveAll(movedEntries, moved.text);
  assert.deepEqual(
    movedResolved.slice(1).map(({ belt }) => belt.items),
    baselineResolved.slice(1).map(({ belt }) => belt.items),
  );

  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    originals.get("alpha.yaml"),
    "utf8",
  );
  const restored = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(restored.ok, true);
  assert.equal(restored.text, baseline.text);
  assert.equal(isListCurrent(baseline.text, restored.text), true);
  assert.deepEqual(
    resolveAll(parsePublicBeltList(restored.text), restored.text),
    baselineResolved,
  );
});
