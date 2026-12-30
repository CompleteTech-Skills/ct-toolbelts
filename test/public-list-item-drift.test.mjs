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

const ALPHA_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ALPHA_URL = "https://tools-a.example.test/mcp";
const ALPHA_URL_DRIFTED = "https://tools-b.example.test/mcp";
const ALPHA_FINGERPRINT = "sha256:" + "1".repeat(64);

const BRAVO_COMMIT = "23456789abcdef0123456789abcdef0123456789";
const BRAVO_FINGERPRINT = "sha256:" + "a".repeat(64);
const BRAVO_FINGERPRINT_DRIFTED = "sha256:" + "b".repeat(64);

const CHARLIE_COMMIT = "fedcba9876543210fedcba9876543210fedcba98";
const CHARLIE_COMMIT_DRIFTED = "abcdef0123456789abcdef0123456789abcdef01";

function alphaYaml({ url = ALPHA_URL } = {}) {
  return [
    "format_version: 1",
    "name: alpha",
    "version: 1.0.0",
    "description: Synthetic alpha belt for nested item drift checks.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - audit website links",
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: alpha-skill",
    "    repo: github.com/example-org/alpha-skills",
    "    path: skills/alpha-skill",
    `    commit: ${ALPHA_COMMIT}`,
    "  - kind: tool",
    "    server: alpha-tools",
    `    url: ${url}`,
    "    tools:",
    "      - name: check_origin",
    `        fingerprint: ${ALPHA_FINGERPRINT}`,
    "",
  ].join("\n");
}

function bravoYaml({ fingerprint = BRAVO_FINGERPRINT } = {}) {
  return [
    "format_version: 1",
    "name: bravo",
    "version: 1.0.0",
    "description: Synthetic bravo belt for nested tool fingerprint checks.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - scan project dependencies",
    "category: software-development",
    "items:",
    "  - kind: skill",
    "    name: bravo-skill",
    "    repo: github.com/example-org/bravo-skills",
    "    path: skills/bravo-skill",
    `    commit: ${BRAVO_COMMIT}`,
    "  - kind: tool",
    "    server: bravo-tools",
    "    package: npm:@example-org/bravo-tools@1.2.3",
    "    tools:",
    "      - name: scan_deps",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function charlieYaml({ commit = CHARLIE_COMMIT } = {}) {
  return [
    "format_version: 1",
    "name: charlie",
    "version: 1.0.0",
    "description: Synthetic charlie belt for exact skill commit checks.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - review release notes",
    "category: writing-and-editing",
    "items:",
    "  - kind: skill",
    "    name: charlie-skill",
    "    repo: github.com/example-org/charlie-skills",
    "    path: skills/charlie-skill",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

async function writeBelts(folder, files) {
  await mkdir(folder, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await writeFile(path.join(folder, name), text, "utf8");
  }
}

function digestMap(list) {
  return new Map(list.belts.map((entry) => [entry.file, entry.sha256]));
}

function assertSearchIdentity(entries, expectedNames) {
  assert.deepEqual(
    entries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      version: entry.version,
      kind: entry.kind,
      sources: entry.sources,
    })),
    expectedNames.map((name) => ({
      id: `belt:["public-list","belts/${name}.yaml"]`,
      name,
      version: "1.0.0",
      kind: { value: "belt", origin: "stated" },
      sources: { value: ["public-belt-list"], origin: "stated" },
    })),
  );
}

test("public list detects nested item drift inside an unchanged belt version", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-item-drift-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const baselineFiles = {
    "alpha.yaml": alphaYaml(),
    "bravo.yaml": bravoYaml(),
    "charlie.yaml": charlieYaml(),
  };

  const baselineDir = path.join(root, "baseline-belts");
  await writeBelts(baselineDir, baselineFiles);

  const baseline = buildBeltList(await readBeltFolder(baselineDir));
  assert.equal(baseline.ok, true);

  const committedPath = path.join(root, "committed-index.json");
  await writeFile(committedPath, baseline.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");
  assert.equal(isListCurrent(committedText, baseline.text), true);

  const baselineDigests = digestMap(baseline.list);
  const baselineSearchEntries = parsePublicBeltList(committedText);
  assertSearchIdentity(baselineSearchEntries, ["alpha", "bravo", "charlie"]);

  const trials = [
    {
      label: "nested tool fingerprint",
      changedFile: "bravo.yaml",
      changedEntry: "belts/bravo.yaml",
      override: {
        "bravo.yaml": bravoYaml({ fingerprint: BRAVO_FINGERPRINT_DRIFTED }),
      },
      assertChangedItem(belt) {
        const toolItem = belt.items.find((item) => item.kind === "tool");
        assert.ok(toolItem);
        assert.equal(toolItem.tools[0].fingerprint, BRAVO_FINGERPRINT_DRIFTED);
      },
    },
    {
      label: "exact skill commit",
      changedFile: "charlie.yaml",
      changedEntry: "belts/charlie.yaml",
      override: {
        "charlie.yaml": charlieYaml({ commit: CHARLIE_COMMIT_DRIFTED }),
      },
      assertChangedItem(belt) {
        const skillItem = belt.items.find((item) => item.kind === "skill");
        assert.ok(skillItem);
        assert.equal(skillItem.commit, CHARLIE_COMMIT_DRIFTED);
      },
    },
    {
      label: "server origin",
      changedFile: "alpha.yaml",
      changedEntry: "belts/alpha.yaml",
      override: {
        "alpha.yaml": alphaYaml({ url: ALPHA_URL_DRIFTED }),
      },
      assertChangedItem(belt) {
        const toolItem = belt.items.find((item) => item.kind === "tool");
        assert.ok(toolItem);
        assert.equal(toolItem.url, ALPHA_URL_DRIFTED);
      },
    },
  ];

  for (const trial of trials) {
    await t.test(`detects ${trial.label} drift`, async () => {
      const trialDir = path.join(
        root,
        `trial-${trial.label.replaceAll(" ", "-")}`,
      );
      await writeBelts(trialDir, { ...baselineFiles, ...trial.override });

      const drifted = buildBeltList(await readBeltFolder(trialDir));
      assert.equal(drifted.ok, true);
      assert.equal(isListCurrent(committedText, drifted.text), false);

      // Rebuilding from the same drifted inputs produces a stable result.
      const driftedAgain = buildBeltList(await readBeltFolder(trialDir));
      assert.equal(driftedAgain.ok, true);
      assert.equal(driftedAgain.text, drifted.text);
      assert.equal(isListCurrent(drifted.text, driftedAgain.text), true);

      // Only the changed file gets a new digest; belt versions stay unchanged.
      const driftedDigests = digestMap(drifted.list);
      assert.equal(drifted.list.belts.length, baseline.list.belts.length);
      for (const entry of drifted.list.belts) {
        assert.equal(entry.belt.version, "1.0.0");
        if (entry.file === trial.changedEntry) {
          assert.notEqual(
            driftedDigests.get(entry.file),
            baselineDigests.get(entry.file),
            `${entry.file} digest should change on ${trial.label} drift`,
          );
          trial.assertChangedItem(entry.belt);
        } else {
          assert.equal(
            driftedDigests.get(entry.file),
            baselineDigests.get(entry.file),
            `${entry.file} digest should stay unchanged`,
          );
        }
      }

      // Public search conversion keeps identity tied to the exact belt.
      const searchEntries = parsePublicBeltList(drifted.text);
      assertSearchIdentity(searchEntries, ["alpha", "bravo", "charlie"]);
      assert.deepEqual(searchEntries, baselineSearchEntries);

      // Restoring the original file restores the committed baseline list.
      await writeFile(
        path.join(trialDir, trial.changedFile),
        baselineFiles[trial.changedFile],
        "utf8",
      );
      const restored = buildBeltList(await readBeltFolder(trialDir));
      assert.equal(restored.ok, true);
      assert.equal(restored.text, committedText);
      assert.equal(isListCurrent(committedText, restored.text), true);
      assert.deepEqual(digestMap(restored.list), baselineDigests);
    });
  }
});
