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
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { comparePublicListDiscoverySiteChanges } from "../packages/core/src/public-list-discovery-site-changes.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SHARED_REPO = "github.com/example-org/shared-skills";
const SHARED_SKILL_NAME = "site-review";
const FOLDER_A = "skills/folder-a";
const FOLDER_B = "skills/folder-b";

function skillYaml({
  name = SHARED_SKILL_NAME,
  repo = SHARED_REPO,
  folder,
  commit = COMMIT,
  foundOn,
}) {
  const lines = [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${folder}`,
    `    commit: ${commit}`,
  ];
  if (foundOn !== undefined) {
    if (foundOn.length === 0) {
      lines.push("    found_on: []");
    } else {
      lines.push("    found_on:", ...foundOn.map((site) => `      - ${site}`));
    }
  }
  return lines;
}

function beltYaml({ name, description, task, skills }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
  ];
  for (const skill of skills) {
    lines.push(...skillYaml(skill));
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

function overallSiteSet(skills) {
  const sites = new Set();
  for (const skill of skills) {
    for (const site of skill.found_on ?? []) {
      sites.add(site);
    }
  }
  return [...sites].sort();
}

function readSkillsByFolder(serializedList, beltName) {
  const entries = parsePublicBeltList(serializedList);
  const entry = entries.find((candidate) => candidate.name === beltName);
  assert.ok(entry, `expected parsed entry for ${beltName}`);
  const resolved = resolveBeltMatch({
    match: publicMatch(entry),
    publicList: serializedList,
  });
  assert.equal(resolved.status, "resolved", beltName);
  const byFolder = new Map();
  for (const item of resolved.belt.items) {
    assert.equal(item.kind, "skill");
    byFolder.set(item.path, item);
  }
  return { entry, resolved, byFolder };
}

async function withTempBelts(t, prefix) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  return { root, beltsFolder };
}

async function buildFromFolder(beltsFolder, { reverse = false } = {}) {
  const files = await readBeltFolder(beltsFolder);
  const ordered = reverse ? [...files].reverse() : files;
  const built = buildBeltList(ordered);
  assert.equal(
    built.ok,
    true,
    built.ok ? undefined : JSON.stringify(built.problems),
  );
  return { files, built };
}

test("moving found_on between identical skills with different folders makes old committed bytes stale and preserves attribution", async (t) => {
  const { root, beltsFolder } = await withTempBelts(
    t,
    "public-list-discovery-site-staleness-",
  );

  const bravoText = beltYaml({
    name: "bravo",
    description: "Unchanged sibling belt for staleness comparison.",
    task: "review release notes",
    skills: [
      {
        name: "release-notes",
        folder: "skills/release-notes",
        foundOn: ["registry.example"],
      },
    ],
  });
  const alphaBefore = beltYaml({
    name: "alpha",
    description: "Synthetic belt with two occurrences of one skill name.",
    task: "audit website links",
    skills: [
      {
        folder: FOLDER_A,
        foundOn: ["alpha-site.example", "shared-site.example"],
      },
      {
        folder: FOLDER_B,
        foundOn: ["beta-site.example"],
      },
    ],
  });

  await writeFile(path.join(beltsFolder, "alpha.yaml"), alphaBefore, "utf8");
  await writeFile(path.join(beltsFolder, "bravo.yaml"), bravoText, "utf8");

  const initial = await buildFromFolder(beltsFolder);
  const committedPath = path.join(root, "index.json");
  await writeFile(committedPath, initial.built.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");
  assert.equal(isListCurrent(committedText, initial.built.text), true);

  // Move "shared-site.example" from FOLDER_A to FOLDER_B while keeping the
  // overall set of sites and every commit, name, and repo identical.
  const alphaAfter = beltYaml({
    name: "alpha",
    description: "Synthetic belt with two occurrences of one skill name.",
    task: "audit website links",
    skills: [
      {
        folder: FOLDER_A,
        foundOn: ["alpha-site.example"],
      },
      {
        folder: FOLDER_B,
        foundOn: ["beta-site.example", "shared-site.example"],
      },
    ],
  });
  await writeFile(path.join(beltsFolder, "alpha.yaml"), alphaAfter, "utf8");

  const rebuilt = await buildFromFolder(beltsFolder);
  assert.equal(isListCurrent(committedText, rebuilt.built.text), false);
  assert.equal(
    isListCurrent(committedText.replaceAll("\n", "\r\n"), rebuilt.built.text),
    false,
  );
  assert.equal(isListCurrent(rebuilt.built.text, rebuilt.built.text), true);

  // Reordered input files and a second unchanged build produce identical bytes.
  const reordered = await buildFromFolder(beltsFolder, { reverse: true });
  assert.equal(reordered.built.text, rebuilt.built.text);
  assert.equal(isListCurrent(rebuilt.built.text, reordered.built.text), true);

  const secondUnchanged = await buildFromFolder(beltsFolder);
  assert.equal(secondUnchanged.built.text, rebuilt.built.text);
  assert.equal(
    isListCurrent(rebuilt.built.text, secondUnchanged.built.text),
    true,
  );

  // Overall set of sites and all commits stay constant; only per-folder
  // attribution changes.
  const beforeAlpha = readSkillsByFolder(committedText, "alpha");
  const afterAlpha = readSkillsByFolder(rebuilt.built.text, "alpha");

  assert.deepEqual(overallSiteSet([...beforeAlpha.byFolder.values()]), [
    "alpha-site.example",
    "beta-site.example",
    "shared-site.example",
  ]);
  assert.deepEqual(
    overallSiteSet([...afterAlpha.byFolder.values()]),
    overallSiteSet([...beforeAlpha.byFolder.values()]),
  );

  assert.deepEqual(beforeAlpha.byFolder.get(FOLDER_A).found_on, [
    "alpha-site.example",
    "shared-site.example",
  ]);
  assert.deepEqual(beforeAlpha.byFolder.get(FOLDER_B).found_on, [
    "beta-site.example",
  ]);

  assert.deepEqual(afterAlpha.byFolder.get(FOLDER_A).found_on, [
    "alpha-site.example",
  ]);
  assert.deepEqual(afterAlpha.byFolder.get(FOLDER_B).found_on, [
    "beta-site.example",
    "shared-site.example",
  ]);

  for (const folder of [FOLDER_A, FOLDER_B]) {
    const beforeSkill = beforeAlpha.byFolder.get(folder);
    const afterSkill = afterAlpha.byFolder.get(folder);
    assert.equal(afterSkill.name, SHARED_SKILL_NAME);
    assert.equal(afterSkill.repo, SHARED_REPO);
    assert.equal(afterSkill.commit, COMMIT);
    assert.equal(afterSkill.commit, beforeSkill.commit);
  }

  // The sibling belt digest and entry remain untouched.
  const beforeBravoRecord = initial.built.list.belts.find(
    (record) => record.file === "belts/bravo.yaml",
  );
  const afterBravoRecord = rebuilt.built.list.belts.find(
    (record) => record.file === "belts/bravo.yaml",
  );
  assert.deepEqual(afterBravoRecord, beforeBravoRecord);

  // The discovery site change helper attributes the move to each folder path
  // without reporting any commit change or sibling change.
  const report = comparePublicListDiscoverySiteChanges(
    committedText,
    rebuilt.built.text,
  );
  assert.equal(report.addedSkills.length, 0);
  assert.equal(report.removedSkills.length, 0);
  assert.equal(report.clearedAttribution.length, 0);
  assert.equal(report.reorderedOnly.length, 0);
  assert.equal(report.unchangedCount, 1);
  assert.equal(report.changedAttribution.length, 2);

  const changeA = report.changedAttribution.find(
    (change) => change.path === FOLDER_A,
  );
  const changeB = report.changedAttribution.find(
    (change) => change.path === FOLDER_B,
  );
  assert.ok(changeA);
  assert.ok(changeB);
  assert.equal(changeA.pinChanged, false);
  assert.equal(changeB.pinChanged, false);
  assert.deepEqual(changeA.removedSites, ["shared-site.example"]);
  assert.deepEqual(changeA.addedSites, []);
  assert.deepEqual(changeB.addedSites, ["shared-site.example"]);
  assert.deepEqual(changeB.removedSites, []);
});

test("omitted found_on and empty found_on list stay distinct through build, stale check, and fresh read", async (t) => {
  const { beltsFolder } = await withTempBelts(
    t,
    "public-list-discovery-site-omitted-vs-empty-",
  );

  // First snapshot: FOLDER_A omits found_on, FOLDER_B has an explicit empty list.
  const firstYaml = beltYaml({
    name: "alpha",
    description: "Synthetic belt distinguishing omitted and empty found_on.",
    task: "check discovery fields",
    skills: [{ folder: FOLDER_A }, { folder: FOLDER_B, foundOn: [] }],
  });
  await writeFile(path.join(beltsFolder, "alpha.yaml"), firstYaml, "utf8");

  const first = await buildFromFolder(beltsFolder);
  const firstRead = readSkillsByFolder(first.built.text, "alpha");
  assert.equal(
    Object.hasOwn(firstRead.byFolder.get(FOLDER_A), "found_on"),
    false,
  );
  assert.equal(
    Object.hasOwn(firstRead.byFolder.get(FOLDER_B), "found_on"),
    true,
  );
  assert.deepEqual(firstRead.byFolder.get(FOLDER_B).found_on, []);

  // Second snapshot: swap omitted vs empty list across the two folders.
  const secondYaml = beltYaml({
    name: "alpha",
    description: "Synthetic belt distinguishing omitted and empty found_on.",
    task: "check discovery fields",
    skills: [{ folder: FOLDER_A, foundOn: [] }, { folder: FOLDER_B }],
  });
  await writeFile(path.join(beltsFolder, "alpha.yaml"), secondYaml, "utf8");

  const second = await buildFromFolder(beltsFolder);
  assert.equal(isListCurrent(first.built.text, second.built.text), false);
  assert.equal(
    isListCurrent(first.built.text.replaceAll("\n", "\r\n"), second.built.text),
    false,
  );
  assert.equal(isListCurrent(second.built.text, second.built.text), true);

  // Fresh reader preserves the distinction for each occurrence.
  const secondRead = readSkillsByFolder(second.built.text, "alpha");
  assert.equal(
    Object.hasOwn(secondRead.byFolder.get(FOLDER_A), "found_on"),
    true,
  );
  assert.deepEqual(secondRead.byFolder.get(FOLDER_A).found_on, []);
  assert.equal(
    Object.hasOwn(secondRead.byFolder.get(FOLDER_B), "found_on"),
    false,
  );

  // Reordered files and a second unchanged build match byte-for-byte.
  const reordered = await buildFromFolder(beltsFolder, { reverse: true });
  assert.equal(reordered.built.text, second.built.text);
  const repeated = await buildFromFolder(beltsFolder);
  assert.equal(repeated.built.text, second.built.text);

  // Neither snapshot changed the set of sites (both empty), so the change
  // summary records zero site additions/removals while the stale check still
  // catches the structural difference.
  const report = comparePublicListDiscoverySiteChanges(
    first.built.text,
    second.built.text,
  );
  assert.equal(report.addedSkills.length, 0);
  assert.equal(report.removedSkills.length, 0);
  assert.equal(report.clearedAttribution.length, 0);
  assert.equal(report.changedAttribution.length, 0);
  assert.equal(report.reorderedOnly.length, 0);
  assert.equal(report.unchangedCount, 2);
});
