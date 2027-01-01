import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";
import { reviewPublicListReappearingVersions } from "../packages/core/src/public-list-reappearing-versions.ts";

const REPO = "github.com/example-org/sample-skills";
const COMMON = "0123456789abcdef0123456789abcdef01234567";
const RED_BEFORE = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const BLUE_BEFORE = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function skill(name, folder, commit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${REPO}`,
    `    path: skills/${folder}`,
    `    commit: ${commit}`,
  ];
}

function belt(name, entries, { comment = "" } = {}) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: Synthetic ${name} belt.`,
      "license: CC-BY-4.0",
      "tasks:",
      "  - check skills",
      "category: testing-and-quality",
      "items:",
      ...entries.flat(),
      comment,
      "",
    ].join("\n"),
  };
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function filesForBuilds() {
  const alphaBefore = belt("alpha", [
    skill("common", "common", COMMON),
    skill("red", "red", RED_BEFORE),
  ]);
  const bravoBefore = belt("bravo", [
    skill("common", "common", COMMON),
    skill("blue", "blue", BLUE_BEFORE),
  ]);
  const charlieBefore = belt("charlie", [skill("common", "common", COMMON)]);
  const alphaReturn = belt("alpha", [
    skill("common", "common", COMMON),
    skill("red", "red", BLUE_BEFORE),
  ]);
  const bravoReturn = belt("bravo", [
    skill("common", "common", COMMON),
    skill("blue", "blue", RED_BEFORE),
  ]);
  const charlieFormatted = belt(
    "charlie",
    [skill("common", "common", COMMON)],
    { comment: "# Formatting only source change\n" },
  );

  return [
    [alphaBefore, bravoBefore, charlieBefore],
    [bravoBefore, charlieBefore],
    [alphaReturn],
    [alphaReturn, bravoReturn, charlieFormatted],
  ];
}

function folderCommits(built) {
  return built.list.belts.flatMap(({ belt: value }) =>
    value.items
      .filter((item) => item.kind === "skill")
      .map(({ path, commit }) => `${path}:${commit}`),
  );
}

test("reappearing versions retain temporal positions and belt scoped pin evidence", () => {
  const sourceBuilds = filesForBuilds();
  const builds = sourceBuilds.map(build);
  const review = reviewPublicListReappearingVersions(builds);

  assert.deepEqual(
    review.reusedVersions.map(
      ({ name, previousBuildIndex, nextBuildIndex, changedGroups }) => ({
        name,
        previousBuildIndex,
        nextBuildIndex,
        changedGroups,
      }),
    ),
    [
      {
        name: "alpha",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        changedGroups: ["member_pins"],
      },
      {
        name: "bravo",
        previousBuildIndex: 1,
        nextBuildIndex: 3,
        changedGroups: ["member_pins"],
      },
    ],
  );
  assert.deepEqual(
    review.sourceOnlyChanges.map(
      ({ name, previousBuildIndex, nextBuildIndex }) => ({
        name,
        previousBuildIndex,
        nextBuildIndex,
      }),
    ),
    [{ name: "charlie", previousBuildIndex: 1, nextBuildIndex: 3 }],
  );

  // The common pin and the two distinct folders preserve repository wide
  // commit totals after alpha and bravo exchange their folder pins.
  const totals = (built) =>
    folderCommits(built)
      .map((entry) => entry.slice(entry.lastIndexOf(":") + 1))
      .sort();
  assert.deepEqual(totals(builds[0]), totals(builds[3]));
  assert.deepEqual(
    totals(builds[0]),
    [COMMON, COMMON, COMMON, RED_BEFORE, BLUE_BEFORE].sort(),
  );

  const alphaInventory = inventoryPublicListPinChanges(
    builds[0].text,
    builds[2],
  );
  assert.equal(alphaInventory.status, "changed");
  const alphaPins = alphaInventory.files.find(
    ({ file }) => file === "belts/alpha.yaml",
  );
  assert.deepEqual(alphaPins?.skills, {
    added: [],
    removed: [],
    commitChanged: [
      {
        repo: REPO,
        path: "skills/red",
        previousCommit: RED_BEFORE,
        currentCommit: BLUE_BEFORE,
        previousName: "red",
        currentName: "red",
      },
    ],
  });

  const bravoInventory = inventoryPublicListPinChanges(
    builds[1].text,
    builds[3],
  );
  assert.equal(bravoInventory.status, "changed");
  const bravoPins = bravoInventory.files.find(
    ({ file }) => file === "belts/bravo.yaml",
  );
  assert.deepEqual(bravoPins?.skills.commitChanged, [
    {
      repo: REPO,
      path: "skills/blue",
      previousCommit: BLUE_BEFORE,
      currentCommit: RED_BEFORE,
      previousName: "blue",
      currentName: "blue",
    },
  ]);
  assert.deepEqual(
    bravoInventory.files.find(({ file }) => file === "belts/alpha.yaml")?.skills
      .commitChanged,
    [],
  );

  const formattingInventory = inventoryPublicListPinChanges(
    builds[1].text,
    builds[3],
  );
  assert.equal(formattingInventory.status, "changed");
  assert.deepEqual(
    formattingInventory.fileOnlyDrift.find(
      ({ file }) => file === "belts/charlie.yaml",
    )?.reasons,
    ["sha256"],
  );

  const reversedBuilds = sourceBuilds.map((files) =>
    build([...files].reverse()),
  );
  assert.deepEqual(
    reversedBuilds.map(({ text }) => text),
    builds.map(({ text }) => text),
  );
  assert.deepEqual(reviewPublicListReappearingVersions(reversedBuilds), review);
});
