import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  realpath,
  rm,
  unlink,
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
import { rehearsePublicListConsumer } from "../packages/core/src/public-list-consumer-rehearsal.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OVERLAPPING_TASK = "audit release notes";

function beltYaml({
  name,
  version,
  description,
  category = "testing-and-quality",
  tasks,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function expectedId(fileName) {
  return `belt:${JSON.stringify(["public-list", `belts/${fileName}`])}`;
}

function projectSearchEntries(text) {
  return parsePublicBeltList(text).map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
    description: entry.description,
    kind: entry.kind,
    sources: entry.sources,
    tasks: entry.tasks,
    sourceTags: entry.sourceTags,
    category: entry.category,
    sourceCategories: entry.sourceCategories,
  }));
}

function buildAndRehearse(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok ? undefined : JSON.stringify(built.problems),
  );
  const rehearsal = rehearsePublicListConsumer(files);
  assert.equal(rehearsal.ok, true);
  assert.deepEqual(rehearsal.missing, []);
  assert.deepEqual(rehearsal.collapsed, []);
  return { built, rehearsal };
}

function assertReverseOrderStable(files, forward) {
  const reversedFiles = [...files].reverse();
  const reversed = buildAndRehearse(reversedFiles);
  assert.equal(reversed.built.text, forward.built.text);
  assert.deepEqual(reversed.built.list, forward.built.list);
  assert.equal(isListCurrent(forward.built.text, reversed.built.text), true);
  assert.deepEqual(reversed.rehearsal, forward.rehearsal);
  assert.deepEqual(
    projectSearchEntries(reversed.built.text),
    projectSearchEntries(forward.built.text),
  );
}

test("removal and later return of a public belt keeps freshness, rehearsal, search metadata, and order stable", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-rehearsal-removal-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaText = beltYaml({
    name: "alpha",
    version: "1.0.0",
    description: "Alpha synthetic belt for release checks.",
    category: "testing-and-quality",
    tasks: [OVERLAPPING_TASK, "verify alpha manifest"],
  });
  const bravoInitialText = beltYaml({
    name: "bravo",
    version: "1.0.0",
    description: "Bravo baseline description before removal.",
    category: "testing-and-quality",
    tasks: [OVERLAPPING_TASK, "inspect legacy changelog"],
  });
  const bravoRestoredText = beltYaml({
    name: "bravo",
    version: "2.0.0",
    description: "Bravo restored description with new tasks.",
    category: "documents-and-files",
    tasks: ["summarize migration guide", "verify bravo bundle"],
  });
  const charlieText = beltYaml({
    name: "charlie",
    version: "1.3.0",
    description: "Charlie synthetic belt for release checks.",
    category: "testing-and-quality",
    tasks: [OVERLAPPING_TASK, "check charlie links"],
  });

  await writeFile(path.join(beltsFolder, "alpha.yaml"), alphaText, "utf8");
  await writeFile(
    path.join(beltsFolder, "bravo.yaml"),
    bravoInitialText,
    "utf8",
  );
  await writeFile(path.join(beltsFolder, "charlie.yaml"), charlieText, "utf8");

  const expectedAlphaEntry = {
    id: expectedId("alpha.yaml"),
    name: "alpha",
    version: "1.0.0",
    description: "Alpha synthetic belt for release checks.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["public-belt-list"], origin: "stated" },
    tasks: {
      value: [
        { verb: "audit", object: "release notes" },
        { verb: "verify", object: "alpha manifest" },
      ],
      origin: "stated",
    },
    sourceTags: undefined,
    category: { value: "testing-and-quality", origin: "stated" },
    sourceCategories: ["testing-and-quality"],
  };
  const expectedCharlieEntry = {
    id: expectedId("charlie.yaml"),
    name: "charlie",
    version: "1.3.0",
    description: "Charlie synthetic belt for release checks.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["public-belt-list"], origin: "stated" },
    tasks: {
      value: [
        { verb: "audit", object: "release notes" },
        { verb: "check", object: "charlie links" },
      ],
      origin: "stated",
    },
    sourceTags: undefined,
    category: { value: "testing-and-quality", origin: "stated" },
    sourceCategories: ["testing-and-quality"],
  };

  // Step 1: baseline build, freshness check, rehearsal, and consumer parse.
  const baselineFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    baselineFiles.map((file) => file.name),
    ["alpha.yaml", "bravo.yaml", "charlie.yaml"],
  );
  const baseline = buildAndRehearse(baselineFiles);
  assert.equal(isListCurrent(baseline.built.text, baseline.built.text), true);
  assert.equal(
    isListCurrent(
      baseline.built.text.replace(/\n/g, "\r\n"),
      baseline.built.text,
    ),
    true,
  );
  assert.deepEqual(baseline.rehearsal.sources, [
    { file: "belts/alpha.yaml", name: "alpha", version: "1.0.0" },
    { file: "belts/bravo.yaml", name: "bravo", version: "1.0.0" },
    { file: "belts/charlie.yaml", name: "charlie", version: "1.3.0" },
  ]);
  assert.deepEqual(baseline.rehearsal.searchable, [
    { id: expectedId("alpha.yaml"), name: "alpha", version: "1.0.0" },
    { id: expectedId("bravo.yaml"), name: "bravo", version: "1.0.0" },
    { id: expectedId("charlie.yaml"), name: "charlie", version: "1.3.0" },
  ]);
  assert.deepEqual(projectSearchEntries(baseline.built.text), [
    expectedAlphaEntry,
    {
      id: expectedId("bravo.yaml"),
      name: "bravo",
      version: "1.0.0",
      description: "Bravo baseline description before removal.",
      kind: { value: "belt", origin: "stated" },
      sources: { value: ["public-belt-list"], origin: "stated" },
      tasks: {
        value: [
          { verb: "audit", object: "release notes" },
          { verb: "inspect", object: "legacy changelog" },
        ],
        origin: "stated",
      },
      sourceTags: undefined,
      category: { value: "testing-and-quality", origin: "stated" },
      sourceCategories: ["testing-and-quality"],
    },
    expectedCharlieEntry,
  ]);
  assertReverseOrderStable(baselineFiles, baseline);

  // Step 2: drop bravo.yaml, check old list is stale, and verify stale metadata is removed.
  await unlink(path.join(beltsFolder, "bravo.yaml"));
  const removedFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    removedFiles.map((file) => file.name),
    ["alpha.yaml", "charlie.yaml"],
  );
  const removed = buildAndRehearse(removedFiles);
  assert.equal(isListCurrent(baseline.built.text, removed.built.text), false);
  assert.equal(isListCurrent(removed.built.text, removed.built.text), true);
  assert.equal(
    isListCurrent(
      removed.built.text.replace(/\n/g, "\r\n"),
      removed.built.text,
    ),
    true,
  );
  assert.deepEqual(removed.rehearsal.sources, [
    { file: "belts/alpha.yaml", name: "alpha", version: "1.0.0" },
    { file: "belts/charlie.yaml", name: "charlie", version: "1.3.0" },
  ]);
  assert.deepEqual(removed.rehearsal.searchable, [
    { id: expectedId("alpha.yaml"), name: "alpha", version: "1.0.0" },
    { id: expectedId("charlie.yaml"), name: "charlie", version: "1.3.0" },
  ]);
  const removedEntries = projectSearchEntries(removed.built.text);
  assert.deepEqual(removedEntries, [expectedAlphaEntry, expectedCharlieEntry]);
  assert.equal(removed.built.text.includes("inspect legacy changelog"), false);
  assert.equal(
    removed.built.text.includes("Bravo baseline description before removal."),
    false,
  );
  assertReverseOrderStable(removedFiles, removed);

  // Step 3: restore bravo.yaml with a new version and changed tasks/metadata.
  await writeFile(
    path.join(beltsFolder, "bravo.yaml"),
    bravoRestoredText,
    "utf8",
  );
  const restoredFiles = await readBeltFolder(beltsFolder);
  assert.deepEqual(
    restoredFiles.map((file) => file.name),
    ["alpha.yaml", "bravo.yaml", "charlie.yaml"],
  );
  const restored = buildAndRehearse(restoredFiles);
  assert.equal(isListCurrent(baseline.built.text, restored.built.text), false);
  assert.equal(isListCurrent(removed.built.text, restored.built.text), false);
  assert.equal(isListCurrent(restored.built.text, restored.built.text), true);
  assert.equal(
    isListCurrent(
      restored.built.text.replace(/\n/g, "\r\n"),
      restored.built.text,
    ),
    true,
  );
  assert.deepEqual(restored.rehearsal.sources, [
    { file: "belts/alpha.yaml", name: "alpha", version: "1.0.0" },
    { file: "belts/bravo.yaml", name: "bravo", version: "2.0.0" },
    { file: "belts/charlie.yaml", name: "charlie", version: "1.3.0" },
  ]);
  assert.deepEqual(restored.rehearsal.searchable, [
    { id: expectedId("alpha.yaml"), name: "alpha", version: "1.0.0" },
    { id: expectedId("bravo.yaml"), name: "bravo", version: "2.0.0" },
    { id: expectedId("charlie.yaml"), name: "charlie", version: "1.3.0" },
  ]);
  const restoredEntries = projectSearchEntries(restored.built.text);
  assert.deepEqual(restoredEntries, [
    expectedAlphaEntry,
    {
      id: expectedId("bravo.yaml"),
      name: "bravo",
      version: "2.0.0",
      description: "Bravo restored description with new tasks.",
      kind: { value: "belt", origin: "stated" },
      sources: { value: ["public-belt-list"], origin: "stated" },
      tasks: {
        value: [
          { verb: "summarize", object: "migration guide" },
          { verb: "verify", object: "bravo bundle" },
        ],
        origin: "stated",
      },
      sourceTags: undefined,
      category: { value: "documents-and-files", origin: "stated" },
      sourceCategories: ["documents-and-files"],
    },
    expectedCharlieEntry,
  ]);
  assert.equal(restored.built.text.includes("inspect legacy changelog"), false);
  assert.equal(
    restored.built.text.includes("Bravo baseline description before removal."),
    false,
  );
  assert.deepEqual(restored.built.list.belts[0], baseline.built.list.belts[0]);
  assert.deepEqual(restored.built.list.belts[2], baseline.built.list.belts[2]);
  assert.notEqual(
    restored.built.list.belts[1].sha256,
    baseline.built.list.belts[1].sha256,
  );
  assertReverseOrderStable(restoredFiles, restored);
});
