import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });

const baseEntry = {
  id: "skill:revision-handoff",
  name: "Team workflow helper",
  description: "Supports routine team work.",
  kind: marked("skill"),
  sources: marked(["synthetic-catalog"]),
  private: false,
  mayBeSaved: true,
};

const revisions = [
  {
    version: "1.0",
    changes: {
      version: "1.0",
      tasks: marked([{ verb: "review", object: "repository permissions" }]),
    },
  },
  {
    version: "2.0",
    changes: {
      version: "2.0",
      description:
        "Checks repository permissions. Use this skill when reviewing contributor access.",
      tasks: marked([{ verb: "review", object: "repository permissions" }]),
      category: marked("security"),
    },
  },
  {
    version: "3.0",
    changes: {
      version: "3.0",
      tasks: marked([{ verb: "review", object: "repository permissions" }]),
      category: marked("security"),
      useCases: marked(["auditing access before onboarding contributors"]),
    },
  },
  {
    version: "4.0",
    changes: {
      version: "4.0",
      description:
        "Writes release announcement content. Use this skill when preparing launch communications.",
      tasks: marked([{ verb: "review", object: "repository permissions" }]),
      useCases: marked(["auditing access before onboarding contributors"]),
    },
    withdraw: ["category"],
  },
  {
    version: "5.0",
    changes: {
      version: "5.0",
      description: "Supports routine team work across several projects.",
      tasks: marked([{ verb: "review", object: "repository permissions" }]),
      useCases: marked(["auditing access before onboarding contributors"]),
    },
  },
];

function currentVersion(previous, revision) {
  const current = { ...previous, ...revision.changes };
  for (const field of revision.withdraw ?? []) delete current[field];
  return current;
}

test("stated fields hand off cleanly as source listings change versions", () => {
  let previousSnapshot = structuredClone(baseEntry);
  const snapshots = [];
  const sourceSnapshots = [];
  let cleanSource = structuredClone(baseEntry);

  for (const revision of revisions) {
    const previousBefore = structuredClone(previousSnapshot);
    const current = currentVersion(previousSnapshot, revision);
    cleanSource = currentVersion(cleanSource, revision);
    const cleanCurrent = structuredClone(cleanSource);

    assert.equal(current.version, revision.version);
    assert.doesNotThrow(() => checkIndexEntry(current));

    const refreshed = inferFields(current);
    const cleanInference = inferFields(cleanCurrent);
    assert.deepEqual(refreshed, cleanInference, `revision ${revision.version}`);
    assert.doesNotThrow(() => checkIndexEntry(refreshed));
    assert.deepEqual(previousSnapshot, previousBefore);

    snapshots.push(structuredClone(refreshed));
    sourceSnapshots.push(cleanCurrent);
    previousSnapshot = refreshed;
  }

  assert.deepEqual(snapshots[0].tasks, {
    value: [{ verb: "review", object: "repository permissions" }],
    origin: "stated",
  });
  assert.deepEqual(snapshots[1].tasks, snapshots[0].tasks);
  assert.deepEqual(snapshots[1].category, marked("security"));
  assert.deepEqual(snapshots[2].useCases, {
    value: ["auditing access before onboarding contributors"],
    origin: "stated",
  });
  assert.deepEqual(snapshots[2].category, snapshots[1].category);

  assert.equal(snapshots[3].category.value, "writing-and-content");
  assert.equal(snapshots[3].category.origin, "worked-out");
  assert.deepEqual(snapshots[3].tasks, snapshots[2].tasks);
  assert.deepEqual(snapshots[3].useCases, snapshots[2].useCases);

  assert.deepEqual(snapshots[4].category, marked("other", "worked-out"));
  assert.deepEqual(snapshots[4].tasks, snapshots[3].tasks);
  assert.deepEqual(snapshots[4].useCases, snapshots[3].useCases);

  for (let index = 0; index < snapshots.length; index++)
    assert.deepEqual(snapshots[index], inferFields(sourceSnapshots[index]));
});
