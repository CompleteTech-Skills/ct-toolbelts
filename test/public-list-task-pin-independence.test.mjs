import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

const REPO = "github.com/example-org/shared-skills";
const SHARED_PATH = "skills/shared-check";
const NAMESAKE_PATH = "skills/other-check";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function beltYaml({ name, tasks, skillName, skillPath, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} belt for offline checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${REPO}`,
    `    path: ${skillPath}`,
    `    commit: ${JSON.stringify(commit)}`,
    "",
  ].join("\n");
}

function collection(states) {
  return states.map((state) => ({
    name: `${state.name}.yaml`,
    text: beltYaml(state),
  }));
}

function mustBuild(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok ? "" : built.problems.map((problem) => problem.message).join("\n"),
  );
  return built;
}

function taskOwners(result) {
  return Object.fromEntries(
    result.entries
      .flatMap((entry) =>
        (entry.tasks?.value ?? []).map((task) => [
          `${task.verb} ${task.object}`,
          entry.name,
        ]),
      )
      .sort(([taskA], [taskB]) => taskA.localeCompare(taskB)),
  );
}

function pinConsumers(list) {
  const consumers = new Map();
  for (const entry of list.belts) {
    for (const item of entry.belt.items) {
      if (item.kind !== "skill") continue;
      const key = JSON.stringify([item.repo, item.path, item.commit]);
      consumers.set(key, [...(consumers.get(key) ?? []), entry.belt.name]);
    }
  }
  return Object.fromEntries(
    [...consumers]
      .sort(([keyA], [keyB]) => keyA.localeCompare(keyB))
      .map(([key, belts]) => [key, belts.sort()]),
  );
}

test("task ownership and exact pin consumers change independently across public list builds", () => {
  const initialStates = [
    {
      name: "alpha-audit",
      tasks: ["audit release notes"],
      skillName: "shared-check",
      skillPath: SHARED_PATH,
      commit: COMMIT_A,
    },
    {
      name: "bravo-review",
      tasks: ["review api contracts"],
      skillName: "shared-check",
      skillPath: SHARED_PATH,
      commit: COMMIT_A,
    },
    {
      name: "charlie-verify",
      tasks: ["verify schema migrations"],
      skillName: "shared-check",
      skillPath: NAMESAKE_PATH,
      commit: COMMIT_A,
    },
  ];
  const taskMovedStates = [
    { ...initialStates[0], tasks: ["inspect release notes"] },
    {
      ...initialStates[1],
      tasks: ["review api contracts", "audit release notes"],
    },
    initialStates[2],
  ];
  const repinnedStates = [
    taskMovedStates[0],
    { ...taskMovedStates[1], commit: COMMIT_B },
    taskMovedStates[2],
  ];
  const removedStates = repinnedStates.slice(1);

  const initialFiles = collection(initialStates);
  const taskMovedFiles = collection(taskMovedStates);
  const repinnedFiles = collection(repinnedStates);
  const removedFiles = collection(removedStates);

  const initial = mustBuild(initialFiles);
  assert.equal(isListCurrent(initial.text, initial.text), true);
  const initialRoundtrip = diagnosePublicListTaskRoundtrip(initialFiles);
  assert.deepEqual(initialRoundtrip.diagnostics, []);
  assert.deepEqual(taskOwners(initialRoundtrip), {
    "audit release notes": "alpha-audit",
    "review api contracts": "bravo-review",
    "verify schema migrations": "charlie-verify",
  });
  assert.deepEqual(pinConsumers(initial.list), {
    [JSON.stringify([REPO, NAMESAKE_PATH, COMMIT_A])]: ["charlie-verify"],
    [JSON.stringify([REPO, SHARED_PATH, COMMIT_A])]: [
      "alpha-audit",
      "bravo-review",
    ],
  });

  // Moving only task metadata leaves all exact skill pins and their consumers intact.
  const taskMoved = mustBuild(taskMovedFiles);
  assert.equal(isListCurrent(initial.text, taskMoved.text), false);
  const taskMovedRoundtrip = diagnosePublicListTaskRoundtrip(taskMovedFiles);
  assert.deepEqual(taskMovedRoundtrip.diagnostics, []);
  assert.deepEqual(taskOwners(taskMovedRoundtrip), {
    "audit release notes": "bravo-review",
    "inspect release notes": "alpha-audit",
    "review api contracts": "bravo-review",
    "verify schema migrations": "charlie-verify",
  });
  assert.deepEqual(pinConsumers(taskMoved.list), pinConsumers(initial.list));
  assert.deepEqual(inventoryPublicListPinChanges(initial.text, taskMoved), {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [
      { file: "belts/alpha-audit.yaml", reasons: ["sha256", "metadata"] },
      { file: "belts/bravo-review.yaml", reasons: ["sha256", "metadata"] },
    ],
    formattingDrift: false,
  });

  // Repinning one consumer preserves its task list and leaves its sibling pin alone.
  const repinned = mustBuild(repinnedFiles);
  assert.equal(isListCurrent(taskMoved.text, repinned.text), false);
  const repinnedRoundtrip = diagnosePublicListTaskRoundtrip(repinnedFiles);
  assert.deepEqual(repinnedRoundtrip.diagnostics, []);
  assert.deepEqual(
    taskOwners(repinnedRoundtrip),
    taskOwners(taskMovedRoundtrip),
  );
  assert.deepEqual(pinConsumers(repinned.list), {
    [JSON.stringify([REPO, NAMESAKE_PATH, COMMIT_A])]: ["charlie-verify"],
    [JSON.stringify([REPO, SHARED_PATH, COMMIT_A])]: ["alpha-audit"],
    [JSON.stringify([REPO, SHARED_PATH, COMMIT_B])]: ["bravo-review"],
  });
  const repinInventory = inventoryPublicListPinChanges(
    taskMoved.text,
    repinned,
  );
  assert.equal(repinInventory.status, "changed");
  assert.deepEqual(repinInventory.files, [
    {
      file: "belts/bravo-review.yaml",
      fileStatus: "modified",
      skills: {
        added: [],
        removed: [],
        commitChanged: [
          {
            repo: REPO,
            path: SHARED_PATH,
            previousCommit: COMMIT_A,
            currentCommit: COMMIT_B,
            previousName: "shared-check",
            currentName: "shared-check",
          },
        ],
      },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [],
        originChanged: [],
      },
    },
  ]);
  assert.deepEqual(repinInventory.fileOnlyDrift, []);
  assert.equal(repinInventory.formattingDrift, false);

  // Removing alpha removes only its file pin; bravo still consumes the shared path.
  const removed = mustBuild(removedFiles);
  assert.equal(isListCurrent(repinned.text, removed.text), false);
  const removedRoundtrip = diagnosePublicListTaskRoundtrip(removedFiles);
  assert.deepEqual(removedRoundtrip.diagnostics, []);
  assert.deepEqual(taskOwners(removedRoundtrip), {
    "audit release notes": "bravo-review",
    "review api contracts": "bravo-review",
    "verify schema migrations": "charlie-verify",
  });
  assert.deepEqual(pinConsumers(removed.list), {
    [JSON.stringify([REPO, NAMESAKE_PATH, COMMIT_A])]: ["charlie-verify"],
    [JSON.stringify([REPO, SHARED_PATH, COMMIT_B])]: ["bravo-review"],
  });
  const removalInventory = inventoryPublicListPinChanges(
    repinned.text,
    removed,
  );
  assert.equal(removalInventory.status, "changed");
  assert.deepEqual(removalInventory.files, [
    {
      file: "belts/alpha-audit.yaml",
      fileStatus: "removed",
      skills: {
        added: [],
        removed: [
          {
            repo: REPO,
            path: SHARED_PATH,
            commit: COMMIT_A,
            name: "shared-check",
          },
        ],
        commitChanged: [],
      },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [],
        originChanged: [],
      },
    },
  ]);
  assert.deepEqual(removalInventory.fileOnlyDrift, []);
  assert.equal(removalInventory.formattingDrift, false);

  // Every build is stable under input permutation, and rebuilding the same state is current.
  for (const [files, built] of [
    [initialFiles, initial],
    [taskMovedFiles, taskMoved],
    [repinnedFiles, repinned],
    [removedFiles, removed],
  ]) {
    assert.equal(
      isListCurrent(built.text, mustBuild([...files].reverse()).text),
      true,
    );
    assert.equal(isListCurrent(built.text, mustBuild(files).text), true);
    assert.deepEqual(
      diagnosePublicListTaskRoundtrip([...files].reverse()),
      diagnosePublicListTaskRoundtrip(files),
    );
  }
  assert.deepEqual(
    inventoryPublicListPinChanges(removed.text, mustBuild(removedFiles)),
    {
      status: "current",
      isCurrent: true,
      files: [],
      fileOnlyDrift: [],
      formattingDrift: false,
    },
  );
});
