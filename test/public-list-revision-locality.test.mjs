import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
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
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const SHARED_SKILL_NAME = "shared-audit";
const SHARED_SKILL_REPO = "github.com/example-org/shared-skills";
const SHARED_SKILL_PATH = "skills/shared-audit";
const SHARED_SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REVISED_SKILL_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";

const SHARED_SERVER_NAME = "shared-tools";
const SHARED_SERVER_PACKAGE = "npm:@example-org/shared-tools@1.2.3";
const SHARED_TOOL_NAME = "inspect_item";
const SHARED_TOOL_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const REVISED_TOOL_FINGERPRINT = `sha256:${"b".repeat(64)}`;

function beltYaml(name, spec) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${spec.version}`,
    `description: ${spec.description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...spec.tasks.map((task) => `  - ${task}`),
    `category: ${spec.category}`,
    "items:",
    "  - kind: skill",
    `    name: ${SHARED_SKILL_NAME}`,
    `    repo: ${SHARED_SKILL_REPO}`,
    `    path: ${SHARED_SKILL_PATH}`,
    `    commit: ${spec.commit ?? SHARED_SKILL_COMMIT}`,
    "  - kind: tool",
    `    server: ${SHARED_SERVER_NAME}`,
    `    package: ${SHARED_SERVER_PACKAGE}`,
    "    tools:",
    `      - name: ${SHARED_TOOL_NAME}`,
    `        fingerprint: ${spec.fingerprint ?? SHARED_TOOL_FINGERPRINT}`,
    "",
  ].join("\n");
}

function entryByFile(list, fileName) {
  const target = `belts/${fileName}`;
  const entry = list.belts.find((item) => item.file === target);
  assert.ok(entry, `expected list entry for ${target}`);
  return entry;
}

function searchableByName(entries, name) {
  const entry = entries.find((item) => item.name === name);
  assert.ok(entry, `expected searchable entry for ${name}`);
  return entry;
}

function searchBeltNames(entries, query) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", ...query },
  });
  const namesById = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => namesById.get(hit.id)).sort();
}

async function withTempDir(prefix, fn) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), prefix));
  const root = await realpath(temporary);
  try {
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("inserting an earlier belt, removing a middle belt, and revising a survivor keep metadata and pins local", async () => {
  await withTempDir("public-list-revision-locality-", async (root) => {
    const beltsFolder = path.join(root, "belts");
    await mkdir(beltsFolder);

    const initialSpecs = {
      bravo: {
        version: "1.1.0",
        description: "Bravo verifies manifest checksums.",
        tasks: ["verify manifest checksums"],
        category: "testing-and-quality",
      },
      charlie: {
        version: "1.2.0",
        description: "Charlie summarizes changelog drafts.",
        tasks: ["summarize changelog drafts"],
        category: "writing-and-content",
      },
      delta: {
        version: "1.3.0",
        description: "Delta checks initial release tags.",
        tasks: ["check initial release tags"],
        category: "software-development",
      },
      echo: {
        version: "1.4.0",
        description: "Echo scans lockfile advisories.",
        tasks: ["scan lockfile advisories"],
        category: "security",
      },
    };

    for (const [name, spec] of Object.entries(initialSpecs)) {
      await writeFile(
        path.join(beltsFolder, `${name}.yaml`),
        beltYaml(name, spec),
        "utf8",
      );
    }

    const initial = buildBeltList(await readBeltFolder(beltsFolder));
    assert.equal(initial.ok, true);
    assert.deepEqual(
      initial.list.belts.map((entry) => entry.file),
      [
        "belts/bravo.yaml",
        "belts/charlie.yaml",
        "belts/delta.yaml",
        "belts/echo.yaml",
      ],
    );

    const committedPath = path.join(root, "committed-index.json");
    await writeFile(committedPath, initial.text, "utf8");
    const committedText = await readFile(committedPath, "utf8");
    assert.equal(isListCurrent(committedText, initial.text), true);

    const initialSearchable = parsePublicBeltList(initial.text);

    // Apply all three edits before the single rebuild:
    // 1. Insert an alphabetically earlier entry.
    // 2. Remove a middle entry.
    // 3. Revise a surviving belt's metadata and pins.
    const finalSpecs = {
      alpha: {
        version: "0.9.0",
        description: "Alpha prepares initial index fixtures.",
        tasks: ["prepare initial index fixtures"],
        category: "data-and-analysis",
      },
      bravo: initialSpecs.bravo,
      delta: {
        version: "2.0.0",
        description: "Delta validates signed release bundles.",
        tasks: ["validate signed release bundles"],
        category: "infrastructure",
        commit: REVISED_SKILL_COMMIT,
        fingerprint: REVISED_TOOL_FINGERPRINT,
      },
      echo: initialSpecs.echo,
    };

    const finalTexts = Object.fromEntries(
      Object.entries(finalSpecs).map(([name, spec]) => [
        `${name}.yaml`,
        beltYaml(name, spec),
      ]),
    );

    await writeFile(
      path.join(beltsFolder, "alpha.yaml"),
      finalTexts["alpha.yaml"],
      "utf8",
    );
    await unlink(path.join(beltsFolder, "charlie.yaml"));
    await writeFile(
      path.join(beltsFolder, "delta.yaml"),
      finalTexts["delta.yaml"],
      "utf8",
    );

    const rebuilt = buildBeltList(await readBeltFolder(beltsFolder));
    assert.equal(rebuilt.ok, true);
    assert.deepEqual(
      rebuilt.list.belts.map((entry) => entry.file),
      [
        "belts/alpha.yaml",
        "belts/bravo.yaml",
        "belts/delta.yaml",
        "belts/echo.yaml",
      ],
    );
    assert.equal(isListCurrent(committedText, rebuilt.text), false);

    const rebuiltSearchable = parsePublicBeltList(rebuilt.text);
    assert.equal(
      rebuiltSearchable.some((entry) => entry.name === "charlie"),
      false,
    );

    // Compare each entry (survivors and the inserted first entry) against a
    // separately built single-file list, including digest and searchable fields.
    for (const name of ["alpha", "bravo", "delta", "echo"]) {
      const fileName = `${name}.yaml`;
      const single = buildBeltList([
        { name: fileName, text: finalTexts[fileName] },
      ]);
      assert.equal(single.ok, true);
      assert.equal(single.list.belts.length, 1);

      const expectedEntry = single.list.belts[0];
      const actualEntry = entryByFile(rebuilt.list, fileName);
      assert.deepEqual(actualEntry, expectedEntry);
      assert.equal(actualEntry.sha256, expectedEntry.sha256);
      assert.deepEqual(actualEntry.belt.items, expectedEntry.belt.items);

      const singleSearchable = parsePublicBeltList(single.text);
      assert.equal(singleSearchable.length, 1);
      assert.deepEqual(
        searchableByName(rebuiltSearchable, name),
        singleSearchable[0],
      );
    }

    // Unchanged survivors keep exact entries and searchable fields from before.
    for (const name of ["bravo", "echo"]) {
      const fileName = `${name}.yaml`;
      assert.deepEqual(
        entryByFile(rebuilt.list, fileName),
        entryByFile(initial.list, fileName),
      );
      assert.deepEqual(
        searchableByName(rebuiltSearchable, name),
        searchableByName(initialSearchable, name),
      );
    }

    // Revised survivor differs from the initial snapshot and carries its new pins.
    const deltaBefore = entryByFile(initial.list, "delta.yaml");
    const deltaAfter = entryByFile(rebuilt.list, "delta.yaml");
    assert.notEqual(deltaAfter.sha256, deltaBefore.sha256);
    assert.equal(deltaAfter.belt.version, "2.0.0");
    assert.equal(deltaAfter.belt.items[0].commit, REVISED_SKILL_COMMIT);
    assert.equal(
      deltaAfter.belt.items[1].tools[0].fingerprint,
      REVISED_TOOL_FINGERPRINT,
    );

    // Searchable fields route strictly to the owning belt.
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "prepare initial index fixtures",
      }),
      ["alpha"],
    );
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "verify manifest checksums",
      }),
      ["bravo"],
    );
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "summarize changelog drafts",
      }),
      [],
    );
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "check initial release tags",
      }),
      [],
    );
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "validate signed release bundles",
      }),
      ["delta"],
    );
    assert.deepEqual(
      searchBeltNames(rebuiltSearchable, {
        task: "scan lockfile advisories",
      }),
      ["echo"],
    );

    // A second build with a different enumeration order matches byte for byte.
    const reversedOrderBuild = buildBeltList([
      { name: "echo.yaml", text: finalTexts["echo.yaml"] },
      { name: "delta.yaml", text: finalTexts["delta.yaml"] },
      { name: "bravo.yaml", text: finalTexts["bravo.yaml"] },
      { name: "alpha.yaml", text: finalTexts["alpha.yaml"] },
    ]);
    assert.equal(reversedOrderBuild.ok, true);
    assert.equal(
      Buffer.compare(
        Buffer.from(reversedOrderBuild.text, "utf8"),
        Buffer.from(rebuilt.text, "utf8"),
      ),
      0,
    );
    assert.equal(isListCurrent(rebuilt.text, reversedOrderBuild.text), true);

    // Rebuilding from a fresh folder populated in a different order also matches.
    const altFolder = path.join(root, "belts-alt");
    await mkdir(altFolder);
    for (const fileName of [
      "echo.yaml",
      "alpha.yaml",
      "delta.yaml",
      "bravo.yaml",
    ]) {
      await writeFile(
        path.join(altFolder, fileName),
        finalTexts[fileName],
        "utf8",
      );
    }
    const altBuild = buildBeltList(await readBeltFolder(altFolder));
    assert.equal(altBuild.ok, true);
    assert.equal(
      Buffer.compare(
        Buffer.from(altBuild.text, "utf8"),
        Buffer.from(rebuilt.text, "utf8"),
      ),
      0,
    );
  });
});
