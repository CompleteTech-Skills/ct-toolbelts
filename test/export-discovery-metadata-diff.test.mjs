import assert from "node:assert/strict";
import test from "node:test";
import { diffExportDiscoveryMetadata } from "../packages/core/src/export-discovery-metadata-diff.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function skill(name, path, found_on, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path,
    commit,
    ...(found_on === undefined ? {} : { found_on }),
  };
}

function belt(items, metadata = {}) {
  return { name: "library", items, ...metadata };
}

test("reports per-occurrence source additions and losses, separating reorders", () => {
  const result = diffExportDiscoveryMetadata(
    belt([
      skill("one", "skills/one", ["skills.sh", "skillsmp"]),
      skill("two", "skills/two", ["agentskill.sh"]),
    ]),
    belt([
      skill("one", "skills/one", ["skillsmp", "skills.directory"]),
      skill("two", "skills/two", []),
    ]),
  );

  assert.deepEqual(result, {
    differences: [
      {
        field: "found_on",
        kind: "changed",
        selectedPosition: 0,
        proposedPosition: 0,
        selected: ["skills.sh", "skillsmp"],
        proposed: ["skillsmp", "skills.directory"],
        added: ["skills.directory"],
        removed: ["skills.sh"],
      },
      {
        field: "found_on",
        kind: "changed",
        selectedPosition: 1,
        proposedPosition: 1,
        selected: ["agentskill.sh"],
        proposed: [],
        added: [],
        removed: ["agentskill.sh"],
      },
    ],
    ambiguousPins: [],
  });

  const reordered = diffExportDiscoveryMetadata(
    belt([skill("one", "skills/one", ["skills.sh", "skillsmp"])]),
    belt([skill("one", "skills/one", ["skillsmp", "skills.sh"])]),
  );
  assert.deepEqual(reordered.differences, [
    {
      field: "found_on",
      kind: "reordered",
      selectedPosition: 0,
      proposedPosition: 0,
      selected: ["skills.sh", "skillsmp"],
      proposed: ["skillsmp", "skills.sh"],
    },
  ]);
});

test("distinguishes omitted optional fields from empty and populated values", () => {
  const result = diffExportDiscoveryMetadata(
    belt([skill("one", "skills/one", undefined)], {
      license: "MIT",
      tasks: ["check sites"],
      category: "testing-and-quality",
    }),
    belt([skill("one", "skills/one", [])], {
      category: "research-and-search",
    }),
  );

  assert.deepEqual(result.differences, [
    {
      field: "tasks",
      kind: "removed",
      selectedPresent: true,
      proposedPresent: false,
      selected: ["check sites"],
      added: [],
      removed: ["check sites"],
    },
    {
      field: "category",
      kind: "changed",
      selectedPresent: true,
      proposedPresent: true,
      selected: "testing-and-quality",
      proposed: "research-and-search",
    },
    {
      field: "license",
      kind: "removed",
      selectedPresent: true,
      proposedPresent: false,
      selected: "MIT",
    },
  ]);
});

test("matches exact pins rather than names, including same names in separate folders", () => {
  const result = diffExportDiscoveryMetadata(
    belt([
      skill("namesake", "skills/one", ["skills.sh"]),
      skill("namesake", "skills/two", ["skillsmp"]),
    ]),
    belt([
      skill("namesake", "skills/two", ["skillsmp", "agentskill.sh"]),
      skill("namesake", "skills/new", ["skills.directory"]),
    ]),
  );

  assert.deepEqual(result.differences, [
    {
      field: "found_on",
      kind: "changed",
      selectedPosition: 1,
      proposedPosition: 0,
      selected: ["skillsmp"],
      proposed: ["skillsmp", "agentskill.sh"],
      added: ["agentskill.sh"],
      removed: [],
    },
  ]);
  assert.deepEqual(result.ambiguousPins, []);
});

test("does not borrow discovery metadata across changed commits or repeated pins", () => {
  const changedCommit = diffExportDiscoveryMetadata(
    belt([skill("one", "skills/one", ["skills.sh"])]),
    belt([skill("one", "skills/one", ["skillsmp"], COMMIT_B)]),
  );
  assert.deepEqual(changedCommit, { differences: [], ambiguousPins: [] });

  const repeated = diffExportDiscoveryMetadata(
    belt([
      skill("one", "skills/one", ["skills.sh"]),
      skill("one copy", "skills/one", ["skillsmp"]),
    ]),
    belt([skill("one", "skills/one", ["agentskill.sh"])]),
  );
  assert.deepEqual(repeated, {
    differences: [],
    ambiguousPins: [
      {
        repo: "github.com/example/skills",
        path: "skills/one",
        commit: COMMIT_A,
        selectedPositions: [0, 1],
        proposedPositions: [0],
      },
    ],
  });

  const introducedRepeated = diffExportDiscoveryMetadata(
    belt([]),
    belt([
      skill("one", "skills/one", ["skills.sh"]),
      skill("one copy", "skills/one", ["skillsmp"]),
    ]),
  );
  assert.deepEqual(introducedRepeated.ambiguousPins, [
    {
      repo: "github.com/example/skills",
      path: "skills/one",
      commit: COMMIT_A,
      selectedPositions: [],
      proposedPositions: [0, 1],
    },
  ]);
});

test("saved and imported namesakes with different repository identities do not match", () => {
  const result = diffExportDiscoveryMetadata(
    belt([
      {
        ...skill("shared", "skills/one", ["skills.sh"]),
        repo: "github.com/example/first",
      },
    ]),
    belt([
      {
        ...skill("shared", "skills/one", ["skillsmp"]),
        repo: "github.com/example/second",
      },
    ]),
  );
  assert.deepEqual(result, { differences: [], ambiguousPins: [] });
});
