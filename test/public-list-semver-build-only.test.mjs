import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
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

const TARGET_FILE = "middle-belt.yaml";
const TARGET_LIST_PATH = `belts/${TARGET_FILE}`;
const TARGET_ENTRY_ID = `belt:${JSON.stringify(["public-list", TARGET_LIST_PATH])}`;

const FIXED_SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FIXED_TOOL_FINGERPRINT = `sha256:${"a".repeat(64)}`;

const VERSION_STEPS = [
  { label: "initial build suffix", version: "1.2.3+build.1" },
  {
    label: "distinct build suffix with identical precedence",
    version: "1.2.3+build.2",
  },
  { label: "prerelease numeric 9", version: "1.2.3-rc.9" },
  { label: "prerelease numeric 10", version: "1.2.3-rc.10" },
];

const NEIGHBORS = [
  {
    file: "alpha-neighbor.yaml",
    name: "alpha-neighbor",
    version: "0.4.0",
    description: "Unchanged neighbor ordered before the target belt.",
    task: "check alpha notes",
    category: "documents-and-files",
    skill: "alpha-check",
    commit: "1111111111111111111111111111111111111111",
    tool: "alpha_ping",
    fingerprint: `sha256:${"1".repeat(64)}`,
  },
  {
    file: "beta-neighbor.yaml",
    name: "beta-neighbor",
    version: "1.0.0+neighbor.1",
    description: "Unchanged neighbor with its own build suffix.",
    task: "check beta links",
    category: "testing-and-quality",
    skill: "beta-check",
    commit: "2222222222222222222222222222222222222222",
    tool: "beta_ping",
    fingerprint: `sha256:${"2".repeat(64)}`,
  },
  {
    file: "yankee-neighbor.yaml",
    name: "yankee-neighbor",
    version: "2.0.0-beta.3",
    description: "Unchanged neighbor ordered after the target belt.",
    task: "check yankee config",
    category: "developer-tools",
    skill: "yankee-check",
    commit: "3333333333333333333333333333333333333333",
    tool: "yankee_ping",
    fingerprint: `sha256:${"3".repeat(64)}`,
  },
  {
    file: "zulu-neighbor.yaml",
    name: "zulu-neighbor",
    version: "3.1.0",
    description: "Last unchanged neighbor in code-unit order.",
    task: "check zulu release",
    category: "testing-and-quality",
    skill: "zulu-check",
    commit: "4444444444444444444444444444444444444444",
    tool: "zulu_ping",
    fingerprint: `sha256:${"4".repeat(64)}`,
  },
];

function renderTargetBelt(version) {
  return [
    "format_version: 1",
    "name: middle-belt",
    `version: ${version}`,
    "description: Synthetic belt for SemVer build metadata freshness checks.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - verify website links",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: link-audit",
    "    repo: github.com/example-org/public-skills",
    "    path: skills/link-audit",
    `    commit: "${FIXED_SKILL_COMMIT}"`,
    "  - kind: tool",
    "    server: audit-tools",
    "    package: npm:@example-org/audit-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FIXED_TOOL_FINGERPRINT}`,
    "",
  ].join("\n");
}

function renderNeighborBelt(neighbor) {
  return [
    "format_version: 1",
    `name: ${neighbor.name}`,
    `version: ${neighbor.version}`,
    `description: ${neighbor.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${neighbor.task}`,
    `category: ${neighbor.category}`,
    "items:",
    "  - kind: skill",
    `    name: ${neighbor.skill}`,
    "    repo: github.com/example-org/public-skills",
    `    path: skills/${neighbor.skill}`,
    `    commit: "${neighbor.commit}"`,
    "  - kind: tool",
    `    server: ${neighbor.name}-tools`,
    `    package: npm:@example-org/${neighbor.name}-tools@1.0.0`,
    "    tools:",
    `      - name: ${neighbor.tool}`,
    `        fingerprint: ${neighbor.fingerprint}`,
    "",
  ].join("\n");
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function withFixtureDir(t, prefix) {
  const rawTemp = await mkdtemp(path.join(os.tmpdir(), prefix));
  const root = await realpath(rawTemp);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, beltsFolder };
}

function buildChecked(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

function assertNoDuplicateBelts(entries, expectedIds) {
  const ids = entries.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, expectedIds);
  const names = entries.map((entry) => entry.name);
  assert.equal(new Set(names).size, names.length);
}

test("public list freshness detects build-metadata-only and prerelease 9->10 edits for a single belt", async (t) => {
  const { beltsFolder } = await withFixtureDir(
    t,
    "public-list-semver-build-only-",
  );
  const targetPath = path.join(beltsFolder, TARGET_FILE);
  const indexPath = path.join(beltsFolder, "index.json");

  const history = [];
  let fixedItems;
  let fixedTasks;

  for (const step of VERSION_STEPS) {
    await t.test(step.label, async () => {
      const yamlText = renderTargetBelt(step.version);
      await writeFile(targetPath, yamlText, "utf8");

      const files = await readBeltFolder(beltsFolder);
      assert.deepEqual(
        files.map((file) => file.name),
        [TARGET_FILE],
      );

      const rebuilt = buildChecked(files);
      for (const previous of history) {
        assert.equal(
          isListCurrent(previous.text, rebuilt.text),
          false,
          `Expected ${previous.version} committed list to be stale for ${step.version}`,
        );
      }

      if (history.length > 0) {
        const committed = await readFile(indexPath, "utf8");
        assert.equal(isListCurrent(committed, rebuilt.text), false);
      }

      await writeFile(indexPath, rebuilt.text, "utf8");
      const currentCommitted = await readFile(indexPath, "utf8");
      assert.equal(isListCurrent(currentCommitted, rebuilt.text), true);

      assert.equal(rebuilt.list.belts.length, 1);
      const record = rebuilt.list.belts[0];
      assert.equal(record.file, TARGET_LIST_PATH);
      assert.equal(record.sha256, sha256(yamlText));
      assert.equal(record.belt.version, step.version);

      if (fixedItems === undefined) {
        fixedItems = structuredClone(record.belt.items);
        fixedTasks = structuredClone(record.belt.tasks);
      } else {
        assert.deepEqual(record.belt.items, fixedItems);
        assert.deepEqual(record.belt.tasks, fixedTasks);
      }

      const entries = parsePublicBeltList(currentCommitted);
      assertNoDuplicateBelts(entries, [TARGET_ENTRY_ID]);
      assert.equal(entries[0].version, step.version);
      assert.deepEqual(entries[0].tasks, {
        value: [{ verb: "verify", object: "website links" }],
        origin: "stated",
      });

      history.push({ version: step.version, text: currentCommitted });
    });
  }

  assert.equal(history.length, VERSION_STEPS.length);
});

test("public list freshness holds with unchanged neighbors in reversed enumeration order", async (t) => {
  const { beltsFolder } = await withFixtureDir(
    t,
    "public-list-semver-neighbors-",
  );
  const targetPath = path.join(beltsFolder, TARGET_FILE);
  const indexPath = path.join(beltsFolder, "index.json");

  for (const neighbor of NEIGHBORS) {
    await writeFile(
      path.join(beltsFolder, neighbor.file),
      renderNeighborBelt(neighbor),
      "utf8",
    );
  }

  const expectedOrder = [
    "belts/alpha-neighbor.yaml",
    "belts/beta-neighbor.yaml",
    TARGET_LIST_PATH,
    "belts/yankee-neighbor.yaml",
    "belts/zulu-neighbor.yaml",
  ];
  const expectedIds = expectedOrder.map(
    (file) => `belt:${JSON.stringify(["public-list", file])}`,
  );

  const history = [];
  let baselineNeighbors;
  let fixedTargetItems;
  let fixedTargetTasks;

  for (const step of VERSION_STEPS) {
    await t.test(step.label, async () => {
      const targetYaml = renderTargetBelt(step.version);
      await writeFile(targetPath, targetYaml, "utf8");

      const folderFiles = await readBeltFolder(beltsFolder);
      const reversedFiles = [...folderFiles].reverse();
      assert.deepEqual(
        reversedFiles.map((file) => file.name),
        folderFiles.map((file) => file.name).reverse(),
      );

      const rebuiltFromFolder = buildChecked(folderFiles);
      const rebuiltFromReversed = buildChecked(reversedFiles);
      assert.equal(rebuiltFromReversed.text, rebuiltFromFolder.text);
      assert.deepEqual(
        rebuiltFromReversed.list.belts.map((entry) => entry.file),
        expectedOrder,
      );

      for (const previous of history) {
        assert.equal(
          isListCurrent(previous.text, rebuiltFromReversed.text),
          false,
          `Expected ${previous.version} committed list to be stale for ${step.version}`,
        );
      }

      if (history.length > 0) {
        const committed = await readFile(indexPath, "utf8");
        assert.equal(isListCurrent(committed, rebuiltFromReversed.text), false);
      }

      await writeFile(indexPath, rebuiltFromReversed.text, "utf8");
      const currentCommitted = await readFile(indexPath, "utf8");
      assert.equal(
        isListCurrent(currentCommitted, rebuiltFromReversed.text),
        true,
      );

      const targetRecord = rebuiltFromReversed.list.belts.find(
        (entry) => entry.file === TARGET_LIST_PATH,
      );
      assert.ok(targetRecord);
      assert.equal(targetRecord.sha256, sha256(targetYaml));
      assert.equal(targetRecord.belt.version, step.version);

      const neighborRecords = rebuiltFromReversed.list.belts.filter(
        (entry) => entry.file !== TARGET_LIST_PATH,
      );
      assert.equal(neighborRecords.length, NEIGHBORS.length);

      if (baselineNeighbors === undefined) {
        baselineNeighbors = structuredClone(neighborRecords);
        fixedTargetItems = structuredClone(targetRecord.belt.items);
        fixedTargetTasks = structuredClone(targetRecord.belt.tasks);
      } else {
        assert.deepEqual(neighborRecords, baselineNeighbors);
        assert.deepEqual(targetRecord.belt.items, fixedTargetItems);
        assert.deepEqual(targetRecord.belt.tasks, fixedTargetTasks);
      }

      const entries = parsePublicBeltList(currentCommitted);
      assertNoDuplicateBelts(entries, expectedIds);

      const targetEntry = entries.find((entry) => entry.id === TARGET_ENTRY_ID);
      assert.ok(targetEntry);
      assert.equal(targetEntry.version, step.version);

      for (const neighbor of NEIGHBORS) {
        const neighborId = `belt:${JSON.stringify(["public-list", `belts/${neighbor.file}`])}`;
        const neighborEntry = entries.find((entry) => entry.id === neighborId);
        assert.ok(neighborEntry);
        assert.equal(neighborEntry.version, neighbor.version);
      }

      history.push({ version: step.version, text: currentCommitted });
    });
  }

  assert.equal(history.length, VERSION_STEPS.length);
});
