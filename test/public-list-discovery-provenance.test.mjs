import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SHARED_SKILL = {
  name: "shared-skill",
  repo: "github.com/example-org/shared-skills",
  path: "skills/shared-skill",
  commit: COMMIT,
};

function beltYaml({ name, task, foundOn }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: Synthetic ${name} belt for provenance checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${SHARED_SKILL.name}`,
    `    repo: ${SHARED_SKILL.repo}`,
    `    path: ${SHARED_SKILL.path}`,
    `    commit: ${SHARED_SKILL.commit}`,
  ];
  if (foundOn !== undefined) {
    lines.push("    found_on:", ...foundOn.map((site) => `      - ${site}`));
  }
  return `${lines.join("\n")}\n`;
}

function publicMatch(entry) {
  return {
    candidate: { source: "public", entry },
    covers: true,
    matched: [],
    missing: [],
  };
}

test("public list keeps skill discovery sites with the right belt through reopen and resolution", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-discovery-provenance-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const original = new Map([
    [
      "alpha.yaml",
      beltYaml({
        name: "alpha",
        task: "audit dependencies",
        foundOn: ["skills.example", "catalog.example"],
      }),
    ],
    [
      "bravo.yaml",
      beltYaml({
        name: "bravo",
        task: "review test results",
        foundOn: ["registry.example"],
      }),
    ],
    [
      "charlie.yaml",
      beltYaml({ name: "charlie", task: "write release notes" }),
    ],
  ]);
  for (const [name, text] of original) {
    await writeFile(path.join(beltsFolder, name), text, "utf8");
  }

  const files = await readBeltFolder(beltsFolder);
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  assert.deepEqual(
    buildBeltList([...files].reverse()),
    built,
    "reordered filenames produce the same complete serialized list",
  );
  const serialized = built.text;
  const entries = parsePublicBeltList(serialized);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["alpha", "bravo", "charlie"],
  );

  const expectedSites = new Map([
    ["alpha", ["skills.example", "catalog.example"]],
    ["bravo", ["registry.example"]],
    ["charlie", undefined],
  ]);
  for (const entry of entries) {
    const resolved = resolveBeltMatch({
      match: publicMatch(entry),
      publicList: serialized,
    });
    assert.equal(resolved.status, "resolved", entry.name);
    assert.equal(resolved.belt.items.length, 1, entry.name);
    const skill = resolved.belt.items[0];
    assert.equal(skill.kind, "skill", entry.name);
    assert.deepEqual(
      {
        name: skill.name,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
      },
      SHARED_SKILL,
      `${entry.name} resolves the exact same pinned skill`,
    );
    const sites = expectedSites.get(entry.name);
    if (sites === undefined) {
      assert.equal(
        Object.hasOwn(skill, "found_on"),
        false,
        "an omitted discovery field remains omitted after reopen",
      );
    } else {
      assert.deepEqual(skill.found_on, sites, `${entry.name} sites stay local`);
    }
  }

  const changedAlpha = beltYaml({
    name: "alpha",
    task: "audit dependencies",
    foundOn: ["skills.example", "new-directory.example"],
  });
  await writeFile(path.join(beltsFolder, "alpha.yaml"), changedAlpha, "utf8");
  const changedFiles = await readBeltFolder(beltsFolder);
  const revised = buildBeltList(changedFiles);
  assert.equal(revised.ok, true);
  assert.equal(isListCurrent(built.text, revised.text), false);
  assert.deepEqual(
    buildBeltList([...changedFiles].reverse()),
    revised,
    "repeated builds remain stable after a discovery site edit",
  );
  const revisedEntries = parsePublicBeltList(revised.text);
  const revisedAlpha = resolveBeltMatch({
    match: publicMatch(revisedEntries.find((entry) => entry.name === "alpha")),
    publicList: revised.text,
  });
  assert.equal(revisedAlpha.status, "resolved");
  assert.deepEqual(revisedAlpha.belt.items[0].found_on, [
    "skills.example",
    "new-directory.example",
  ]);

  const unchangedNames = ["bravo", "charlie"];
  for (const name of unchangedNames) {
    assert.deepEqual(
      revisedEntries.find((entry) => entry.name === name),
      entries.find((entry) => entry.name === name),
      `${name} public search entry is unchanged`,
    );
    const before = built.list.belts.find((record) => record.belt.name === name);
    const after = revised.list.belts.find(
      (record) => record.belt.name === name,
    );
    assert.deepEqual(after, before, `${name} serialized belt is unchanged`);
  }
});
