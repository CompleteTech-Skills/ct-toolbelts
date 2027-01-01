import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { comparePublicListDiscoverySiteChanges } from "../packages/core/src/public-list-discovery-site-changes.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_GAMMA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

const FORWARD_SITES = ["skills.sh", "skillsmp", "lobehub"];
const REVERSE_SITES = [...FORWARD_SITES].reverse();

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeSkillBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  skills,
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
  ];
  for (const skill of skills) {
    lines.push(
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${skill.path}`,
      `    commit: ${skill.commit}`,
    );
    if (skill.foundOn !== undefined) {
      if (skill.foundOn.length === 0) {
        lines.push("    found_on: []");
      } else {
        lines.push(
          "    found_on:",
          ...skill.foundOn.map((site) => `      - ${site}`),
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

async function withTempDir(t, fn) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "ct-discovery-order-roundtrip-"),
  );
  const dir = await realpath(raw);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  await fn(dir);
}

function entryByFile(list, file) {
  const found = list.belts.find((entry) => entry.file === file);
  assert.ok(found, `expected belt entry for ${file}`);
  return found;
}

function buildBaselineFixture() {
  const sharedRepo = "github.com/example-org/shared-skills";

  const bravoSkills = [
    {
      name: "folder-a-skill",
      repo: sharedRepo,
      path: "skills/folder-a",
      commit: COMMIT_ALPHA,
      foundOn: FORWARD_SITES,
    },
    {
      name: "folder-b-skill",
      repo: sharedRepo,
      path: "skills/folder-b",
      commit: COMMIT_BETA,
      foundOn: REVERSE_SITES,
    },
  ];

  const alpha = {
    name: "alpha-omitted.yaml",
    text: makeSkillBeltYaml({
      name: "alpha-omitted",
      description: "Synthetic belt with omitted optional found_on.",
      tasks: ["review docs"],
      category: "documents-and-files",
      skills: [
        {
          name: "alpha-skill",
          repo: "github.com/example-org/alpha-skills",
          path: "skills/alpha",
          commit: COMMIT_GAMMA,
        },
      ],
    }),
  };

  const bravo = {
    name: "bravo-paired.yaml",
    text: makeSkillBeltYaml({
      name: "bravo-paired",
      description: "Synthetic belt with opposite discovery orders.",
      tasks: ["audit links"],
      category: "testing-and-quality",
      skills: bravoSkills,
    }),
  };

  const charlie = {
    name: "charlie-empty.yaml",
    text: makeSkillBeltYaml({
      name: "charlie-empty",
      description: "Synthetic belt with empty optional found_on.",
      tasks: ["summarize notes"],
      category: "writing-and-content",
      skills: [
        {
          name: "charlie-skill",
          repo: "github.com/example-org/charlie-skills",
          path: "skills/charlie",
          commit: COMMIT_GAMMA,
          foundOn: [],
        },
      ],
    }),
  };

  const bravoOneReversedText = makeSkillBeltYaml({
    name: "bravo-paired",
    description: "Synthetic belt with opposite discovery orders.",
    tasks: ["audit links"],
    category: "testing-and-quality",
    skills: [{ ...bravoSkills[0], foundOn: REVERSE_SITES }, bravoSkills[1]],
  });

  return {
    alpha,
    bravo,
    charlie,
    files: [alpha, bravo, charlie],
    bravoOneReversedText,
    sharedRepo,
  };
}

test("permuted file enumeration produces identical public list output preserving opposite discovery orders", () => {
  const fixture = buildBaselineFixture();
  const baseline = buildBeltList(fixture.files);
  assert.equal(baseline.ok, true);

  const expectedFileOrder = fixture.files
    .map((f) => f.name)
    .sort(compareCodeUnits)
    .map((name) => `belts/${name}`);
  assert.deepEqual(
    baseline.list.belts.map((entry) => entry.file),
    expectedFileOrder,
  );

  for (const ordered of permutations(fixture.files)) {
    const built = buildBeltList(ordered);
    assert.equal(built.ok, true);
    assert.equal(built.text, baseline.text);
    assert.deepEqual(built.list, baseline.list);
    assert.equal(isListCurrent(baseline.text, built.text), true);
  }

  // Serialized JSON matches the built list object verbatim.
  assert.deepEqual(JSON.parse(baseline.text), baseline.list);

  // Opposite discovery orders survive verbatim on their respective folders.
  const bravoEntry = entryByFile(baseline.list, "belts/bravo-paired.yaml");
  assert.deepEqual(
    bravoEntry.belt.items.map((item) => ({
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      found_on: item.found_on,
    })),
    [
      {
        name: "folder-a-skill",
        repo: fixture.sharedRepo,
        path: "skills/folder-a",
        commit: COMMIT_ALPHA,
        found_on: FORWARD_SITES,
      },
      {
        name: "folder-b-skill",
        repo: fixture.sharedRepo,
        path: "skills/folder-b",
        commit: COMMIT_BETA,
        found_on: REVERSE_SITES,
      },
    ],
  );

  // CRLF line endings in committed output remain equivalent to LF output.
  const crlfCommitted = baseline.text.replaceAll("\n", "\r\n");
  assert.equal(isListCurrent(crlfCommitted, baseline.text), true);
});

test("reversing one skill discovery list fails freshness, keeps repo and neighbor attribution fixed, and preserves search entries", async (t) => {
  await withTempDir(t, async (dir) => {
    const fixture = buildBaselineFixture();
    const indexPath = path.join(dir, "index.json");

    for (const file of fixture.files) {
      await writeFile(path.join(dir, file.name), file.text, "utf8");
    }

    const initialFiles = await readBeltFolder(dir);
    const baseline = buildBeltList(initialFiles);
    assert.equal(baseline.ok, true);
    await writeFile(indexPath, baseline.text, "utf8");

    const committedBefore = await readFile(indexPath, "utf8");
    assert.equal(isListCurrent(committedBefore, baseline.text), true);

    // Reverse only folder-a's found_on list; keep pins, belt version, and folder-b fixed.
    await writeFile(
      path.join(dir, "bravo-paired.yaml"),
      fixture.bravoOneReversedText,
      "utf8",
    );

    const updatedFiles = await readBeltFolder(dir);
    const rebuilt = buildBeltList(updatedFiles);
    assert.equal(rebuilt.ok, true);

    // Freshness check detects the order-only change.
    assert.equal(isListCurrent(committedBefore, rebuilt.text), false);

    // Permuted file enumeration still yields identical serialized output after the edit.
    for (const ordered of permutations(updatedFiles)) {
      const permuted = buildBeltList(ordered);
      assert.equal(permuted.ok, true);
      assert.equal(permuted.text, rebuilt.text);
    }

    // Only bravo's digest changes; folder-a keeps its repo, path, and commit pin.
    const oldBravo = entryByFile(baseline.list, "belts/bravo-paired.yaml");
    const newBravo = entryByFile(rebuilt.list, "belts/bravo-paired.yaml");
    assert.notEqual(newBravo.sha256, oldBravo.sha256);
    assert.equal(newBravo.belt.version, oldBravo.belt.version);
    assert.deepEqual(newBravo.belt.items[0], {
      kind: "skill",
      name: "folder-a-skill",
      repo: fixture.sharedRepo,
      path: "skills/folder-a",
      commit: COMMIT_ALPHA,
      found_on: REVERSE_SITES,
    });
    // Sibling folder in the same repo is untouched; no attribution transfers between folders.
    assert.deepEqual(newBravo.belt.items[1], oldBravo.belt.items[1]);

    // Neighbor belts remain completely unchanged.
    for (const neighborFile of [
      "belts/alpha-omitted.yaml",
      "belts/charlie-empty.yaml",
    ]) {
      const oldNeighbor = entryByFile(baseline.list, neighborFile);
      const newNeighbor = entryByFile(rebuilt.list, neighborFile);
      assert.equal(newNeighbor.sha256, oldNeighbor.sha256);
      assert.deepEqual(newNeighbor.belt, oldNeighbor.belt);
    }

    // Discovery-site diff reports only folder-a as reordered with unchanged pin.
    const diff = comparePublicListDiscoverySiteChanges(
      baseline.text,
      rebuilt.text,
    );
    assert.equal(diff.addedSkills.length, 0);
    assert.equal(diff.removedSkills.length, 0);
    assert.equal(diff.changedAttribution.length, 0);
    assert.equal(diff.clearedAttribution.length, 0);
    assert.equal(diff.reorderedOnly.length, 1);
    assert.equal(diff.unchangedCount, 3);
    assert.equal(diff.reorderedOnly[0].beltName, "bravo-paired");
    assert.equal(diff.reorderedOnly[0].repo, fixture.sharedRepo);
    assert.equal(diff.reorderedOnly[0].path, "skills/folder-a");
    assert.equal(diff.reorderedOnly[0].pinChanged, false);
    assert.equal(diff.reorderedOnly[0].orderChanged, true);
    assert.deepEqual(diff.reorderedOnly[0].previousFoundOn, FORWARD_SITES);
    assert.deepEqual(diff.reorderedOnly[0].nextFoundOn, REVERSE_SITES);
    assert.deepEqual(diff.reorderedOnly[0].addedSites, []);
    assert.deepEqual(diff.reorderedOnly[0].removedSites, []);

    // Downstream search entries remain identical and retain public-list attribution.
    const baselineEntries = parsePublicBeltList(baseline.text);
    const rebuiltEntries = parsePublicBeltList(rebuilt.text);
    assert.deepEqual(rebuiltEntries, baselineEntries);
    assert.equal(rebuiltEntries.length, 3);

    for (const entry of rebuiltEntries) {
      assert.deepEqual(entry.sources, {
        value: ["public-belt-list"],
        origin: "stated",
      });
      assert.equal(entry.private, false);
      assert.equal(entry.mayBeSaved, true);
    }

    const byTask = searchIndex(rebuiltEntries, {
      text: "audit links",
      filters: { task: "audit links" },
    });
    assert.equal(byTask.total, 1);
    assert.equal(
      byTask.hits[0].id,
      'belt:["public-list","belts/bravo-paired.yaml"]',
    );

    // Discovery site labels do not leak into search results.
    for (const site of FORWARD_SITES) {
      const bySite = searchIndex(rebuiltEntries, { text: site });
      assert.equal(bySite.total, 0);
      assert.deepEqual(bySite.hits, []);
    }

    // Restoring original discovery order restores exact serialized list and freshness.
    await writeFile(
      path.join(dir, "bravo-paired.yaml"),
      fixture.bravo.text,
      "utf8",
    );
    const restored = buildBeltList(await readBeltFolder(dir));
    assert.equal(restored.ok, true);
    assert.equal(restored.text, committedBefore);
    assert.equal(isListCurrent(committedBefore, restored.text), true);
  });
});

test("omitted and empty optional found_on lists remain distinct in output and stale checks but match in search entries", () => {
  const omittedYaml = makeSkillBeltYaml({
    name: "optional-check",
    description: "Synthetic belt testing omitted versus empty found_on.",
    tasks: ["check links"],
    category: "testing-and-quality",
    skills: [
      {
        name: "optional-skill",
        repo: "github.com/example-org/optional-skills",
        path: "skills/optional",
        commit: COMMIT_ALPHA,
      },
    ],
  });

  const emptyYaml = makeSkillBeltYaml({
    name: "optional-check",
    description: "Synthetic belt testing omitted versus empty found_on.",
    tasks: ["check links"],
    category: "testing-and-quality",
    skills: [
      {
        name: "optional-skill",
        repo: "github.com/example-org/optional-skills",
        path: "skills/optional",
        commit: COMMIT_ALPHA,
        foundOn: [],
      },
    ],
  });

  const omittedBuilt = buildBeltList([
    { name: "optional-check.yaml", text: omittedYaml },
  ]);
  const emptyBuilt = buildBeltList([
    { name: "optional-check.yaml", text: emptyYaml },
  ]);

  assert.equal(omittedBuilt.ok, true);
  assert.equal(emptyBuilt.ok, true);

  const omittedItem = omittedBuilt.list.belts[0].belt.items[0];
  const emptyItem = emptyBuilt.list.belts[0].belt.items[0];

  assert.equal(Object.hasOwn(omittedItem, "found_on"), false);
  assert.equal(Object.hasOwn(emptyItem, "found_on"), true);
  assert.deepEqual(emptyItem.found_on, []);

  assert.notEqual(
    omittedBuilt.list.belts[0].sha256,
    emptyBuilt.list.belts[0].sha256,
  );
  assert.equal(isListCurrent(omittedBuilt.text, emptyBuilt.text), false);

  const omittedEntries = parsePublicBeltList(omittedBuilt.text);
  const emptyEntries = parsePublicBeltList(emptyBuilt.text);
  assert.deepEqual(omittedEntries, emptyEntries);
  assert.deepEqual(omittedEntries[0].sources, {
    value: ["public-belt-list"],
    origin: "stated",
  });
});

test("reader and builder reject repeated discovery sites in found_on", () => {
  const repeatedYaml = makeSkillBeltYaml({
    name: "repeated-sites",
    description: "Synthetic belt with duplicate discovery site.",
    tasks: ["check links"],
    category: "testing-and-quality",
    skills: [
      {
        name: "dup-skill",
        repo: "github.com/example-org/dup-skills",
        path: "skills/dup",
        commit: COMMIT_ALPHA,
        foundOn: ["skills.sh", "lobehub", "skills.sh"],
      },
    ],
  });

  const readerResult = readBelt(repeatedYaml);
  assert.equal(readerResult.ok, false);
  assert.ok(
    readerResult.problems.some(
      (problem) =>
        problem.field === "items[0].found_on[2]" &&
        problem.message === "Duplicate entry.",
    ),
  );

  const builderResult = buildBeltList([
    { name: "repeated-sites.yaml", text: repeatedYaml },
  ]);
  assert.equal(builderResult.ok, false);
  assert.ok(
    builderResult.problems.some(
      (problem) =>
        problem.file === "belts/repeated-sites.yaml" &&
        problem.message.includes("items[0].found_on[2]") &&
        problem.message.includes("Duplicate entry."),
    ),
  );
});
