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
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const SHARED_TASK = "verify release artifacts";
const ALPHA_OLD_TASK = "audit test coverage";
const BRAVO_OLD_TASK = "convert draft markdown";

const ALPHA_OLD_CATEGORY = "testing-and-quality";
const BRAVO_OLD_CATEGORY = "documents-and-files";

const ALPHA_OLD_DESCRIPTION = "Inspect test coverage reports before release.";
const BRAVO_OLD_DESCRIPTION = "Convert release drafts into structured notes.";

const ITEM_PINS = {
  "alpha-belt": {
    skill: {
      name: "alpha-check",
      repo: "github.com/example-org/alpha-skills",
      path: "skills/alpha-check",
      commit: "111111111111111111111111111111111111abcd",
    },
    tool: {
      server: "alpha-tools",
      package: "npm:@example-org/alpha-tools@1.0.0",
      name: "run_alpha_check",
      fingerprint: `sha256:${"a".repeat(64)}`,
    },
  },
  "bravo-belt": {
    skill: {
      name: "bravo-convert",
      repo: "github.com/example-org/bravo-skills",
      path: "skills/bravo-convert",
      commit: "222222222222222222222222222222222222bcde",
    },
    tool: {
      server: "bravo-tools",
      package: "npm:@example-org/bravo-tools@2.0.0",
      name: "run_bravo_convert",
      fingerprint: `sha256:${"b".repeat(64)}`,
    },
  },
};

function beltYaml(name, metadata) {
  const pins = ITEM_PINS[name];
  assert.ok(pins, `expected item pins for ${name}`);
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${metadata.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...metadata.tasks.map((task) => `  - ${task}`),
    `category: ${metadata.category}`,
    "items:",
    "  - kind: skill",
    `    name: ${pins.skill.name}`,
    `    repo: ${pins.skill.repo}`,
    `    path: ${pins.skill.path}`,
    `    commit: ${pins.skill.commit}`,
    "  - kind: tool",
    `    server: ${pins.tool.server}`,
    `    package: ${pins.tool.package}`,
    "    tools:",
    `      - name: ${pins.tool.name}`,
    `        fingerprint: ${pins.tool.fingerprint}`,
    "",
  ].join("\n");
}

function entryByName(list, name) {
  const entry = list.belts.find((item) => item.belt.name === name);
  assert.ok(entry, `expected list entry for ${name}`);
  return entry;
}

function categoryCounts(list) {
  const counts = {};
  for (const entry of list.belts) {
    const category = entry.belt.category;
    counts[category] = (counts[category] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
  );
}

function allTasksSorted(list) {
  return list.belts.flatMap((entry) => entry.belt.tasks ?? []).sort();
}

function taskVocabulary(list) {
  return [...new Set(allTasksSorted(list))];
}

function searchBeltNames(entries, filters) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", ...filters },
  });
  const nameById = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => nameById.get(hit.id)).sort();
}

async function writeFolder(folder, metadataByName) {
  await mkdir(folder, { recursive: true });
  for (const [name, metadata] of Object.entries(metadataByName)) {
    await writeFile(
      path.join(folder, `${name}.yaml`),
      beltYaml(name, metadata),
      "utf8",
    );
  }
}

test("detects stale public list when two belts exchange discovery metadata", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-crossed-metadata-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const oldMetadata = {
    "alpha-belt": {
      description: ALPHA_OLD_DESCRIPTION,
      category: ALPHA_OLD_CATEGORY,
      tasks: [ALPHA_OLD_TASK, SHARED_TASK],
    },
    "bravo-belt": {
      description: BRAVO_OLD_DESCRIPTION,
      category: BRAVO_OLD_CATEGORY,
      tasks: [BRAVO_OLD_TASK, SHARED_TASK],
    },
  };

  const revisedMetadata = {
    "alpha-belt": oldMetadata["bravo-belt"],
    "bravo-belt": oldMetadata["alpha-belt"],
  };

  const oldFolder = path.join(root, "old-belts");
  const revisedFolder = path.join(root, "revised-belts");
  await writeFolder(oldFolder, oldMetadata);
  await writeFolder(revisedFolder, revisedMetadata);

  const oldFiles = await readBeltFolder(oldFolder);
  const oldBuilt = buildBeltList(oldFiles);
  assert.equal(oldBuilt.ok, true);
  assert.equal(oldBuilt.list.belts.length, 2);

  const oldArtifactPath = path.join(root, "old-index.json");
  await writeFile(oldArtifactPath, oldBuilt.text, "utf8");
  const oldArtifact = await readFile(oldArtifactPath, "utf8");

  assert.equal(isListCurrent(oldArtifact, oldBuilt.text), true);
  assert.equal(
    isListCurrent(oldArtifact.replace(/\n/g, "\r\n"), oldBuilt.text),
    true,
  );

  const revisedFiles = await readBeltFolder(revisedFolder);
  const revisedBuilt = buildBeltList(revisedFiles);
  assert.equal(revisedBuilt.ok, true);
  assert.equal(revisedBuilt.list.belts.length, 2);

  // Old artifact must fail currency check against revised build.
  assert.equal(isListCurrent(oldArtifact, revisedBuilt.text), false);
  assert.equal(isListCurrent(revisedBuilt.text, oldArtifact), false);

  // Rebuilding from reversed input order produces the exact same bytes.
  const reversedBuilt = buildBeltList([...revisedFiles].reverse());
  assert.equal(reversedBuilt.ok, true);
  assert.equal(reversedBuilt.text, revisedBuilt.text);
  assert.deepEqual(
    Buffer.from(reversedBuilt.text, "utf8"),
    Buffer.from(revisedBuilt.text, "utf8"),
  );
  assert.equal(isListCurrent(reversedBuilt.text, revisedBuilt.text), true);

  // Aggregate category counts, task vocabulary, and item pins stay identical.
  assert.deepEqual(
    categoryCounts(revisedBuilt.list),
    categoryCounts(oldBuilt.list),
  );
  assert.deepEqual(categoryCounts(revisedBuilt.list), {
    "documents-and-files": 1,
    "testing-and-quality": 1,
  });
  assert.deepEqual(
    taskVocabulary(revisedBuilt.list),
    taskVocabulary(oldBuilt.list),
  );
  assert.deepEqual(
    allTasksSorted(revisedBuilt.list),
    allTasksSorted(oldBuilt.list),
  );

  for (const name of ["alpha-belt", "bravo-belt"]) {
    const before = entryByName(oldBuilt.list, name);
    const after = entryByName(revisedBuilt.list, name);
    assert.equal(after.file, before.file);
    assert.equal(after.belt.name, before.belt.name);
    assert.equal(after.belt.version, before.belt.version);
    assert.notEqual(after.sha256, before.sha256);
    assert.deepEqual(after.belt.items, before.belt.items);
    assert.deepEqual(after.belt.tasks, revisedMetadata[name].tasks);
    assert.equal(after.belt.category, revisedMetadata[name].category);
    assert.equal(after.belt.description, revisedMetadata[name].description);
  }

  // Public search projection reflects the exchanged metadata and shared task.
  const oldEntries = parsePublicBeltList(oldArtifact);
  const revisedEntries = parsePublicBeltList(revisedBuilt.text);

  assert.deepEqual(searchBeltNames(oldEntries, { task: ALPHA_OLD_TASK }), [
    "alpha-belt",
  ]);
  assert.deepEqual(searchBeltNames(oldEntries, { task: BRAVO_OLD_TASK }), [
    "bravo-belt",
  ]);
  assert.deepEqual(searchBeltNames(oldEntries, { task: SHARED_TASK }), [
    "alpha-belt",
    "bravo-belt",
  ]);
  assert.deepEqual(
    searchBeltNames(oldEntries, { category: ALPHA_OLD_CATEGORY }),
    ["alpha-belt"],
  );
  assert.deepEqual(
    searchBeltNames(oldEntries, { category: BRAVO_OLD_CATEGORY }),
    ["bravo-belt"],
  );

  assert.deepEqual(searchBeltNames(revisedEntries, { task: ALPHA_OLD_TASK }), [
    "bravo-belt",
  ]);
  assert.deepEqual(searchBeltNames(revisedEntries, { task: BRAVO_OLD_TASK }), [
    "alpha-belt",
  ]);
  assert.deepEqual(searchBeltNames(revisedEntries, { task: SHARED_TASK }), [
    "alpha-belt",
    "bravo-belt",
  ]);
  assert.deepEqual(
    searchBeltNames(revisedEntries, { category: ALPHA_OLD_CATEGORY }),
    ["bravo-belt"],
  );
  assert.deepEqual(
    searchBeltNames(revisedEntries, { category: BRAVO_OLD_CATEGORY }),
    ["alpha-belt"],
  );
  assert.deepEqual(
    searchBeltNames(revisedEntries, {
      category: ALPHA_OLD_CATEGORY,
      task: SHARED_TASK,
    }),
    ["bravo-belt"],
  );
  assert.deepEqual(
    searchBeltNames(revisedEntries, {
      category: BRAVO_OLD_CATEGORY,
      task: SHARED_TASK,
    }),
    ["alpha-belt"],
  );
});

test("checks mixed revision after restoring one belt file", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-crossed-metadata-mixed-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const oldMetadata = {
    "alpha-belt": {
      description: ALPHA_OLD_DESCRIPTION,
      category: ALPHA_OLD_CATEGORY,
      tasks: [ALPHA_OLD_TASK, SHARED_TASK],
    },
    "bravo-belt": {
      description: BRAVO_OLD_DESCRIPTION,
      category: BRAVO_OLD_CATEGORY,
      tasks: [BRAVO_OLD_TASK, SHARED_TASK],
    },
  };

  const revisedMetadata = {
    "alpha-belt": oldMetadata["bravo-belt"],
    "bravo-belt": oldMetadata["alpha-belt"],
  };

  const oldFolder = path.join(root, "old-belts");
  const revisedFolder = path.join(root, "revised-belts");
  const mixedFolder = path.join(root, "mixed-belts");
  await writeFolder(oldFolder, oldMetadata);
  await writeFolder(revisedFolder, revisedMetadata);
  await writeFolder(mixedFolder, revisedMetadata);

  // Restore alpha-belt.yaml to its old revision while keeping bravo-belt.yaml revised.
  const restoredAlpha = await readFile(
    path.join(oldFolder, "alpha-belt.yaml"),
    "utf8",
  );
  await writeFile(
    path.join(mixedFolder, "alpha-belt.yaml"),
    restoredAlpha,
    "utf8",
  );

  const oldBuilt = buildBeltList(await readBeltFolder(oldFolder));
  const revisedBuilt = buildBeltList(await readBeltFolder(revisedFolder));
  const mixedFiles = await readBeltFolder(mixedFolder);
  const mixedBuilt = buildBeltList(mixedFiles);
  assert.equal(oldBuilt.ok, true);
  assert.equal(revisedBuilt.ok, true);
  assert.equal(mixedBuilt.ok, true);

  // Mixed revision matches neither the old artifact nor the revised artifact.
  assert.equal(isListCurrent(oldBuilt.text, mixedBuilt.text), false);
  assert.equal(isListCurrent(revisedBuilt.text, mixedBuilt.text), false);
  assert.equal(isListCurrent(mixedBuilt.text, mixedBuilt.text), true);

  // Rebuilding mixed revision from reversed order produces the exact same bytes.
  const mixedReversed = buildBeltList([...mixedFiles].reverse());
  assert.equal(mixedReversed.ok, true);
  assert.equal(mixedReversed.text, mixedBuilt.text);
  assert.deepEqual(
    Buffer.from(mixedReversed.text, "utf8"),
    Buffer.from(mixedBuilt.text, "utf8"),
  );

  // Alpha matches old; bravo matches revised; item pins stay intact for both.
  assert.deepEqual(
    entryByName(mixedBuilt.list, "alpha-belt"),
    entryByName(oldBuilt.list, "alpha-belt"),
  );
  assert.deepEqual(
    entryByName(mixedBuilt.list, "bravo-belt"),
    entryByName(revisedBuilt.list, "bravo-belt"),
  );
  assert.deepEqual(
    entryByName(mixedBuilt.list, "alpha-belt").belt.items,
    entryByName(oldBuilt.list, "alpha-belt").belt.items,
  );
  assert.deepEqual(
    entryByName(mixedBuilt.list, "bravo-belt").belt.items,
    entryByName(oldBuilt.list, "bravo-belt").belt.items,
  );

  // Mixed revision shifts aggregate category counts and task distribution.
  assert.deepEqual(categoryCounts(mixedBuilt.list), {
    "testing-and-quality": 2,
  });
  const mixedEntries = parsePublicBeltList(mixedBuilt.text);
  assert.deepEqual(searchBeltNames(mixedEntries, { task: ALPHA_OLD_TASK }), [
    "alpha-belt",
    "bravo-belt",
  ]);
  assert.deepEqual(searchBeltNames(mixedEntries, { task: BRAVO_OLD_TASK }), []);
  assert.deepEqual(searchBeltNames(mixedEntries, { task: SHARED_TASK }), [
    "alpha-belt",
    "bravo-belt",
  ]);
  assert.deepEqual(
    searchBeltNames(mixedEntries, { category: ALPHA_OLD_CATEGORY }),
    ["alpha-belt", "bravo-belt"],
  );
  assert.deepEqual(
    searchBeltNames(mixedEntries, { category: BRAVO_OLD_CATEGORY }),
    [],
  );
});
