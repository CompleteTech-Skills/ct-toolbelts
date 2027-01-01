import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const SHARED_SKILL_LINES = [
  "items:",
  "  - kind: skill",
  "    name: site-review",
  "    repo: github.com/example-org/shared-skills",
  "    path: skills/site-review",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "    found_on:",
  "      - skills.sh",
];

function makeBeltYaml({
  name,
  version,
  description,
  task,
  category = "testing-and-quality",
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    `category: ${category}`,
    ...SHARED_SKILL_LINES,
    "",
  ].join("\n");
}

async function withTempDir(fn) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-version-only-"),
  );
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runVersionOnlyRebuildCheck({
  dir,
  nextVersion,
  reverseAfterRebuild = false,
}) {
  const alphaInitial = makeBeltYaml({
    name: "alpha-check",
    version: "1.0.0",
    description: "Check a release website before launch.",
    task: "check release website",
  });
  const betaShared = makeBeltYaml({
    name: "beta-check",
    version: "2.0.0",
    description: "Audit a staging website with the same skill.",
    task: "audit staging website",
  });

  const alphaPath = path.join(dir, "alpha-check.yaml");
  const betaPath = path.join(dir, "beta-check.yaml");
  await writeFile(alphaPath, alphaInitial, "utf8");
  await writeFile(betaPath, betaShared, "utf8");

  const initialFiles = await readBeltFolder(dir);
  const initialBuilt = buildBeltList(
    reverseAfterRebuild ? [...initialFiles].reverse() : initialFiles,
  );
  assert.equal(initialBuilt.ok, true);

  const initialEntries = parsePublicBeltList(initialBuilt.text);
  assert.equal(initialEntries.length, 2);

  const initialBetaRecord = initialBuilt.list.belts.find(
    (entry) => entry.file === "belts/beta-check.yaml",
  );
  const initialAlphaRecord = initialBuilt.list.belts.find(
    (entry) => entry.file === "belts/alpha-check.yaml",
  );
  assert.ok(initialAlphaRecord);
  assert.ok(initialBetaRecord);

  const initialBetaEntry = initialEntries.find(
    (entry) => entry.name === "beta-check",
  );
  const initialAlphaEntry = initialEntries.find(
    (entry) => entry.name === "alpha-check",
  );
  assert.ok(initialAlphaEntry);
  assert.ok(initialBetaEntry);

  // Change only alpha-check's version; all item pins and discovery fields stay fixed.
  const alphaUpdated = alphaInitial.replace(
    "version: 1.0.0",
    `version: ${nextVersion}`,
  );
  assert.notEqual(alphaUpdated, alphaInitial);
  await writeFile(alphaPath, alphaUpdated, "utf8");

  const rebuiltFiles = await readBeltFolder(dir);
  const orderedRebuiltFiles = reverseAfterRebuild
    ? [...rebuiltFiles].reverse()
    : rebuiltFiles;
  const rebuilt = buildBeltList(orderedRebuiltFiles);
  assert.equal(rebuilt.ok, true);

  // Existing stale-list comparison detects the version-only change.
  assert.equal(isListCurrent(initialBuilt.text, rebuilt.text), false);
  assert.equal(
    isListCurrent(initialBuilt.text.replaceAll("\n", "\r\n"), rebuilt.text),
    false,
  );

  // Raw list: only alpha-check's version and digest change; item pins and beta-check stay identical.
  const rebuiltAlphaRecord = rebuilt.list.belts.find(
    (entry) => entry.file === "belts/alpha-check.yaml",
  );
  const rebuiltBetaRecord = rebuilt.list.belts.find(
    (entry) => entry.file === "belts/beta-check.yaml",
  );
  assert.ok(rebuiltAlphaRecord);
  assert.ok(rebuiltBetaRecord);

  assert.equal(rebuiltAlphaRecord.belt.version, nextVersion);
  assert.notEqual(rebuiltAlphaRecord.sha256, initialAlphaRecord.sha256);
  assert.deepEqual(
    { ...rebuiltAlphaRecord.belt, version: initialAlphaRecord.belt.version },
    initialAlphaRecord.belt,
  );
  assert.deepEqual(rebuiltBetaRecord, initialBetaRecord);

  // Parse the rebuilt bytes with parsePublicBeltList and verify search discovery.
  const rebuiltEntries = parsePublicBeltList(rebuilt.text);
  assert.equal(rebuiltEntries.length, 2);

  const rebuiltAlphaEntry = rebuiltEntries.find(
    (entry) => entry.id === initialAlphaEntry.id,
  );
  const rebuiltBetaEntry = rebuiltEntries.find(
    (entry) => entry.id === initialBetaEntry.id,
  );
  assert.ok(rebuiltAlphaEntry);
  assert.ok(rebuiltBetaEntry);

  assert.equal(rebuiltAlphaEntry.version, nextVersion);
  assert.deepEqual(
    { ...rebuiltAlphaEntry, version: initialAlphaEntry.version },
    initialAlphaEntry,
  );
  assert.deepEqual(rebuiltBetaEntry, initialBetaEntry);

  const searchResult = searchIndex(rebuiltEntries, {
    text: "check release website",
    filters: { kind: "belt", category: "testing-and-quality" },
  });
  assert.equal(searchResult.hits[0]?.id, rebuiltAlphaEntry.id);

  // Second rebuild is byte-stable.
  const secondRebuild = buildBeltList(orderedRebuiltFiles);
  assert.equal(secondRebuild.ok, true);
  assert.equal(secondRebuild.text, rebuilt.text);
  assert.equal(isListCurrent(rebuilt.text, secondRebuild.text), true);

  // Reversing the input order produces the exact same bytes.
  const oppositeOrderFiles = reverseAfterRebuild
    ? rebuiltFiles
    : [...rebuiltFiles].reverse();
  const reversedRebuild = buildBeltList(oppositeOrderFiles);
  assert.equal(reversedRebuild.ok, true);
  assert.equal(reversedRebuild.text, rebuilt.text);
  assert.equal(isListCurrent(rebuilt.text, reversedRebuild.text), true);

  // Verify the order of belts in the rebuilt list stays sorted by file name.
  assert.deepEqual(
    rebuilt.list.belts.map((entry) => entry.file),
    ["belts/alpha-check.yaml", "belts/beta-check.yaml"],
  );
}

test("version-only belt change rebuilds stale list, preserves sibling sharing the same skill, and stays discoverable", async () => {
  await withTempDir(async (dir) => {
    await runVersionOnlyRebuildCheck({ dir, nextVersion: "1.1.0" });
  });
});

test("version-only change with reversed input order and prerelease version stays byte-stable and discoverable", async () => {
  await withTempDir(async (dir) => {
    await runVersionOnlyRebuildCheck({
      dir,
      nextVersion: "1.2.0-rc.1",
      reverseAfterRebuild: true,
    });
  });
});
