import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { reviewPublicListReappearingVersions } from "../packages/core/src/public-list-reappearing-versions.ts";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

function beltFile(name, version, tasks) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${name} belt for offline checks.`,
      "license: CC-BY-4.0",
      "tasks:",
      ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
      "category: testing-and-quality",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/${name}`,
      `    commit: ${JSON.stringify("0".repeat(40))}`,
      "",
    ].join("\n"),
  };
}

function build(...files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result;
}

const initialTasks = ["review links", "check images", "summarize reports"];
const restoredTasks = [
  "summarize reports",
  "review links",
  "check updated images",
];

test("an exact belt version returning after a list gap uses restored tasks", () => {
  const initialFiles = [
    beltFile("alpha", "1.0.0", initialTasks),
    beltFile("bravo", "1.0.0", ["audit releases", "review changes"]),
  ];
  const initial = build(...initialFiles);
  const gap = build(
    beltFile("bravo", "1.0.0", ["audit releases", "review changes"]),
  );
  const restoredFile = beltFile("alpha", "1.0.0", restoredTasks);
  const restoredFiles = [
    restoredFile,
    beltFile("bravo", "1.0.0", ["audit releases", "review changes"]),
  ];
  const restored = build(...restoredFiles);

  assert.deepEqual(
    reviewPublicListReappearingVersions([initial, gap, restored]),
    {
      reusedVersions: [
        {
          name: "alpha",
          version: "1.0.0",
          previousFile: "belts/alpha.yaml",
          file: "belts/alpha.yaml",
          previousBuildIndex: 0,
          nextBuildIndex: 2,
          previousSha256: initial.list.belts.find(
            ({ belt }) => belt.name === "alpha",
          ).sha256,
          nextSha256: restored.list.belts.find(
            ({ belt }) => belt.name === "alpha",
          ).sha256,
          changedGroups: ["discovery_metadata"],
        },
      ],
      sourceOnlyChanges: [],
    },
  );

  const roundtrip = diagnosePublicListTaskRoundtrip(restoredFiles);
  assert.deepEqual(roundtrip.diagnostics, []);
  const alpha = roundtrip.entries.find(({ name }) => name === "alpha");
  assert.deepEqual(alpha.tasks.value, [
    { verb: "summarize", object: "reports" },
    { verb: "review", object: "links" },
    { verb: "check", object: "updated images" },
  ]);
  assert.equal(isListCurrent(initial.text, restored.text), false);

  const identicalReturn = build(...initialFiles);
  assert.deepEqual(
    reviewPublicListReappearingVersions([initial, gap, identicalReturn]),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );

  const bumpedReturn = build(
    beltFile("alpha", "2.0.0", restoredTasks),
    beltFile("bravo", "1.0.0", ["audit releases", "review changes"]),
  );
  assert.deepEqual(
    reviewPublicListReappearingVersions([initial, gap, bumpedReturn]),
    { reusedVersions: [], sourceOnlyChanges: [] },
  );
});
