import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { reviewPublicListReappearingVersions } from "../packages/core/src/public-list-reappearing-versions.ts";
import { comparePublicBeltListTasks } from "../packages/core/src/public-list-task-retirement.ts";

function beltFile(name, version, tasks, description = `${name} belt.`) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${description}`,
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

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result;
}

function shaFor(result, name) {
  const entry = result.list.belts.find(({ belt }) => belt.name === name);
  assert.ok(entry, `missing belt ${name}`);
  return entry.sha256;
}

function makeScenario(reverseOrder = false) {
  const order = (files) => (reverseOrder ? [...files].reverse() : files);

  const alphaInitial = beltFile("alpha", "1.0.0", [
    "check links",
    "summarize reports",
  ]);
  const alphaEdited = beltFile("alpha", "1.0.0", [
    "check links",
    "summarize weekly reports",
  ]);
  const bravo = beltFile("bravo", "1.0.0", ["check links", "audit releases"]);
  const bravoEdited = beltFile("bravo", "1.0.0", [
    "check links",
    "audit release notes",
  ]);

  const initial = build(order([alphaInitial, bravo]));
  const dropped = build(order([bravo]));
  const empty = build([]);
  assert.deepEqual(empty.list.belts, []);

  // A failed build that omits both alpha and bravo.
  const failed = buildBeltList([
    { name: "broken.yaml", text: "format_version: 99\n" },
  ]);
  assert.equal(failed.ok, false);

  const returned = build(order([alphaEdited, bravo]));
  const returnedBothEdited = build(order([alphaEdited, bravoEdited]));

  return {
    initial,
    dropped,
    empty,
    failed,
    returned,
    returnedBothEdited,
  };
}

test("task coverage and version reuse across a dropped belt, a failed build, and an edited return", () => {
  const forward = makeScenario(false);
  const reverse = makeScenario(true);

  // Drop alpha while bravo still advertises the shared task "check links".
  const dropImpact = comparePublicBeltListTasks(
    forward.initial.text,
    forward.dropped.text,
  );
  assert.deepEqual(dropImpact, {
    lost: [
      {
        task: "summarize reports",
        beforeFiles: ["belts/alpha.yaml"],
        afterFiles: [],
        removedFrom: ["belts/alpha.yaml"],
        addedTo: [],
      },
    ],
    gained: [],
    reduced: [
      {
        task: "check links",
        beforeFiles: ["belts/alpha.yaml", "belts/bravo.yaml"],
        afterFiles: ["belts/bravo.yaml"],
        removedFrom: ["belts/alpha.yaml"],
        addedTo: [],
      },
    ],
    expanded: [],
    shifted: [],
    unchangedCount: 1,
  });

  // Bring back alpha 1.0.0 with edited task wording after the drop.
  const returnFromDrop = comparePublicBeltListTasks(
    forward.dropped.text,
    forward.returned.text,
  );
  assert.deepEqual(returnFromDrop, {
    lost: [],
    gained: [
      {
        task: "summarize weekly reports",
        beforeFiles: [],
        afterFiles: ["belts/alpha.yaml"],
        removedFrom: [],
        addedTo: ["belts/alpha.yaml"],
      },
    ],
    reduced: [],
    expanded: [
      {
        task: "check links",
        beforeFiles: ["belts/bravo.yaml"],
        afterFiles: ["belts/alpha.yaml", "belts/bravo.yaml"],
        removedFrom: [],
        addedTo: ["belts/alpha.yaml"],
      },
    ],
    shifted: [],
    unchangedCount: 1,
  });

  // Comparing initial directly against returned shows only the replaced wording.
  const initialToReturned = comparePublicBeltListTasks(
    forward.initial.text,
    forward.returned.text,
  );
  assert.deepEqual(initialToReturned, {
    lost: [
      {
        task: "summarize reports",
        beforeFiles: ["belts/alpha.yaml"],
        afterFiles: [],
        removedFrom: ["belts/alpha.yaml"],
        addedTo: [],
      },
    ],
    gained: [
      {
        task: "summarize weekly reports",
        beforeFiles: [],
        afterFiles: ["belts/alpha.yaml"],
        removedFrom: [],
        addedTo: ["belts/alpha.yaml"],
      },
    ],
    reduced: [],
    expanded: [],
    shifted: [],
    unchangedCount: 2,
  });

  // The failed build cannot be used as a list snapshot or establish an absence.
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([
        forward.initial,
        forward.dropped,
        forward.failed,
        forward.returned,
      ]),
    /builds\[2\]/,
  );
  assert.throws(
    () =>
      reviewPublicListReappearingVersions([
        forward.initial,
        forward.failed,
        forward.returned,
      ]),
    /builds\[1\]/,
  );

  // Version history across the successful snapshots only.
  const builds = [forward.initial, forward.dropped, forward.returned];
  const snapshotCopy = structuredClone(builds);
  const review = reviewPublicListReappearingVersions(builds);
  assert.deepEqual(review, {
    reusedVersions: [
      {
        name: "alpha",
        version: "1.0.0",
        previousFile: "belts/alpha.yaml",
        file: "belts/alpha.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        previousSha256: shaFor(forward.initial, "alpha"),
        nextSha256: shaFor(forward.returned, "alpha"),
        changedGroups: ["discovery_metadata"],
      },
    ],
    sourceOnlyChanges: [],
  });
  assert.deepEqual(builds, snapshotCopy);

  // Results are stable when input file order and list entry order are reversed.
  assert.deepEqual(
    comparePublicBeltListTasks(reverse.initial.text, reverse.dropped.text),
    dropImpact,
  );
  assert.deepEqual(
    comparePublicBeltListTasks(reverse.dropped.text, reverse.returned.text),
    returnFromDrop,
  );
  assert.deepEqual(
    comparePublicBeltListTasks(reverse.initial.text, reverse.returned.text),
    initialToReturned,
  );
  const reversedBuilds = [reverse.initial, reverse.dropped, reverse.returned];
  assert.deepEqual(reviewPublicListReappearingVersions(reversedBuilds), review);
  for (const { list } of reversedBuilds) {
    list.belts.reverse();
  }
  assert.deepEqual(reviewPublicListReappearingVersions(reversedBuilds), review);
});

test("a genuine successful empty list establishes absence for both belts", () => {
  const forward = makeScenario(false);
  const reverse = makeScenario(true);

  const dropToEmpty = comparePublicBeltListTasks(
    forward.dropped.text,
    forward.empty.text,
  );
  assert.deepEqual(dropToEmpty, {
    lost: [
      {
        task: "audit releases",
        beforeFiles: ["belts/bravo.yaml"],
        afterFiles: [],
        removedFrom: ["belts/bravo.yaml"],
        addedTo: [],
      },
      {
        task: "check links",
        beforeFiles: ["belts/bravo.yaml"],
        afterFiles: [],
        removedFrom: ["belts/bravo.yaml"],
        addedTo: [],
      },
    ],
    gained: [],
    reduced: [],
    expanded: [],
    shifted: [],
    unchangedCount: 0,
  });

  const emptyToReturned = comparePublicBeltListTasks(
    forward.empty.text,
    forward.returned.text,
  );
  assert.deepEqual(emptyToReturned, {
    lost: [],
    gained: [
      {
        task: "audit releases",
        beforeFiles: [],
        afterFiles: ["belts/bravo.yaml"],
        removedFrom: [],
        addedTo: ["belts/bravo.yaml"],
      },
      {
        task: "check links",
        beforeFiles: [],
        afterFiles: ["belts/alpha.yaml", "belts/bravo.yaml"],
        removedFrom: [],
        addedTo: ["belts/alpha.yaml", "belts/bravo.yaml"],
      },
      {
        task: "summarize weekly reports",
        beforeFiles: [],
        afterFiles: ["belts/alpha.yaml"],
        removedFrom: [],
        addedTo: ["belts/alpha.yaml"],
      },
    ],
    reduced: [],
    expanded: [],
    shifted: [],
    unchangedCount: 0,
  });

  // With bravo unchanged, only alpha 1.0.0 is flagged as a reused version.
  const reviewWithUnchangedBravo = reviewPublicListReappearingVersions([
    forward.initial,
    forward.dropped,
    forward.empty,
    forward.returned,
  ]);
  assert.deepEqual(reviewWithUnchangedBravo, {
    reusedVersions: [
      {
        name: "alpha",
        version: "1.0.0",
        previousFile: "belts/alpha.yaml",
        file: "belts/alpha.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 3,
        previousSha256: shaFor(forward.initial, "alpha"),
        nextSha256: shaFor(forward.returned, "alpha"),
        changedGroups: ["discovery_metadata"],
      },
    ],
    sourceOnlyChanges: [],
  });

  // Without the empty list, an edited bravo was never absent so only alpha is reported.
  const reviewWithoutGapForBravo = reviewPublicListReappearingVersions([
    forward.initial,
    forward.dropped,
    forward.returnedBothEdited,
  ]);
  assert.deepEqual(reviewWithoutGapForBravo, {
    reusedVersions: [
      {
        name: "alpha",
        version: "1.0.0",
        previousFile: "belts/alpha.yaml",
        file: "belts/alpha.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        previousSha256: shaFor(forward.initial, "alpha"),
        nextSha256: shaFor(forward.returnedBothEdited, "alpha"),
        changedGroups: ["discovery_metadata"],
      },
    ],
    sourceOnlyChanges: [],
  });

  // With the empty list, both alpha (last seen at 0) and bravo (last seen at 1) are reported.
  const reviewWithGapForBoth = reviewPublicListReappearingVersions([
    forward.initial,
    forward.dropped,
    forward.empty,
    forward.returnedBothEdited,
  ]);
  assert.deepEqual(reviewWithGapForBoth, {
    reusedVersions: [
      {
        name: "alpha",
        version: "1.0.0",
        previousFile: "belts/alpha.yaml",
        file: "belts/alpha.yaml",
        previousBuildIndex: 0,
        nextBuildIndex: 3,
        previousSha256: shaFor(forward.initial, "alpha"),
        nextSha256: shaFor(forward.returnedBothEdited, "alpha"),
        changedGroups: ["discovery_metadata"],
      },
      {
        name: "bravo",
        version: "1.0.0",
        previousFile: "belts/bravo.yaml",
        file: "belts/bravo.yaml",
        previousBuildIndex: 1,
        nextBuildIndex: 3,
        previousSha256: shaFor(forward.dropped, "bravo"),
        nextSha256: shaFor(forward.returnedBothEdited, "bravo"),
        changedGroups: ["discovery_metadata"],
      },
    ],
    sourceOnlyChanges: [],
  });

  // Stable results with reversed input order.
  assert.deepEqual(
    comparePublicBeltListTasks(reverse.dropped.text, reverse.empty.text),
    dropToEmpty,
  );
  assert.deepEqual(
    comparePublicBeltListTasks(reverse.empty.text, reverse.returned.text),
    emptyToReturned,
  );
  const reversedBuilds = [
    reverse.initial,
    reverse.dropped,
    reverse.empty,
    reverse.returnedBothEdited,
  ];
  assert.deepEqual(
    reviewPublicListReappearingVersions(reversedBuilds),
    reviewWithGapForBoth,
  );
  for (const { list } of reversedBuilds) {
    list.belts.reverse();
  }
  assert.deepEqual(
    reviewPublicListReappearingVersions(reversedBuilds),
    reviewWithGapForBoth,
  );
});
