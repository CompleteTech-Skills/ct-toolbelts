import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { comparePublicBeltListTaskCategoryIntersections } from "../packages/core/src/public-task-category-intersections.ts";

function makeBeltYaml({ name, tasks, category }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    ...(tasks.length ? ["tasks:", ...tasks.map((task) => `  - ${task}`)] : []),
    ...(category === undefined ? [] : [`category: ${category}`]),
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "",
  ].join("\n");
}

function buildList(files) {
  const built = buildBeltList(
    files.map(({ name, tasks, category }) => ({
      name: `${name}.yaml`,
      text: makeBeltYaml({ name, tasks, category }),
    })),
  );
  assert.equal(
    built.ok,
    true,
    built.ok ? "" : built.problems.map((p) => p.message).join("\n"),
  );
  return built.text;
}

test("finds category losses and additions while overall task coverage survives", () => {
  const before = buildList([
    { name: "alpha", tasks: ["check links"], category: "security" },
    { name: "beta", tasks: ["check links"], category: "security" },
  ]);
  const after = buildList([
    { name: "alpha", tasks: ["check links"], category: "documents-and-files" },
    { name: "beta", tasks: ["check links"], category: "security" },
  ]);

  assert.deepEqual(
    comparePublicBeltListTaskCategoryIntersections(before, after),
    {
      removed: [
        {
          task: "check links",
          category: "security",
          beforeFiles: ["belts/alpha.yaml", "belts/beta.yaml"],
          afterFiles: ["belts/beta.yaml"],
          removedFrom: ["belts/alpha.yaml"],
          addedTo: [],
        },
      ],
      added: [
        {
          task: "check links",
          category: "documents-and-files",
          beforeFiles: [],
          afterFiles: ["belts/alpha.yaml"],
          removedFrom: [],
          addedTo: ["belts/alpha.yaml"],
        },
      ],
    },
  );
});

test("keeps uncategorized entries distinct from explicit other", () => {
  const before = buildList([
    { name: "none", tasks: ["review changes"] },
    { name: "other", tasks: ["review changes"], category: "other" },
  ]);
  const after = buildList([
    { name: "none", tasks: ["review changes"], category: "other" },
    { name: "other", tasks: ["review changes"] },
  ]);

  const result = comparePublicBeltListTaskCategoryIntersections(before, after);
  assert.deepEqual(
    result.removed.map(({ category }) => category),
    [null, "other"],
  );
  assert.deepEqual(
    result.added.map(({ category }) => category),
    [null, "other"],
  );
  assert.deepEqual(result.removed[0].removedFrom, ["belts/none.yaml"]);
  assert.deepEqual(result.removed[1].removedFrom, ["belts/other.yaml"]);
});

test("treats category metadata removal as a move to uncategorized", () => {
  const before = buildList([
    { name: "stable", tasks: ["check links"], category: "security" },
  ]);
  const after = buildList([{ name: "stable", tasks: ["check links"] }]);
  const result = comparePublicBeltListTaskCategoryIntersections(before, after);

  assert.deepEqual(result.removed, [
    {
      task: "check links",
      category: "security",
      beforeFiles: ["belts/stable.yaml"],
      afterFiles: [],
      removedFrom: ["belts/stable.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.added, [
    {
      task: "check links",
      category: null,
      beforeFiles: [],
      afterFiles: ["belts/stable.yaml"],
      removedFrom: [],
      addedTo: ["belts/stable.yaml"],
    },
  ]);
});

test("tracks free-text category removal and renaming separately from other", () => {
  const beforeRemoval = buildList([
    { name: "custom", tasks: ["check links"], category: "custom-category" },
    { name: "other", tasks: ["check links"], category: "other" },
  ]);
  const afterRemoval = buildList([
    { name: "custom", tasks: ["check links"] },
    { name: "other", tasks: ["check links"], category: "other" },
  ]);
  const removed = comparePublicBeltListTaskCategoryIntersections(
    beforeRemoval,
    afterRemoval,
  );
  assert.deepEqual(
    removed.removed.map(({ category }) => category),
    ["custom-category"],
  );
  assert.deepEqual(
    removed.added.map(({ category }) => category),
    [null],
  );

  const beforeRename = buildList([
    { name: "custom", tasks: ["check links"], category: "custom-a" },
    { name: "other", tasks: ["check links"], category: "other" },
  ]);
  const afterRename = buildList([
    { name: "custom", tasks: ["check links"], category: "custom-b" },
    { name: "other", tasks: ["check links"], category: "other" },
  ]);
  const renamed = comparePublicBeltListTaskCategoryIntersections(
    beforeRename,
    afterRename,
  );
  assert.deepEqual(
    renamed.removed.map(({ category }) => category),
    ["custom-a"],
  );
  assert.deepEqual(
    renamed.added.map(({ category }) => category),
    ["custom-b"],
  );
});

test("ignores category churn when the task disappears globally", () => {
  const before = buildList([
    { name: "stable", tasks: ["check links"], category: "security" },
    { name: "gone", tasks: ["audit logs"], category: "security" },
  ]);
  const after = buildList([
    { name: "stable", tasks: ["check links"], category: "security" },
  ]);
  assert.deepEqual(
    comparePublicBeltListTaskCategoryIntersections(before, after),
    { removed: [], added: [] },
  );
});

test("is deterministic for reordered inputs and rejects invalid list versions", () => {
  const a = { name: "a", tasks: ["check links"], category: "security" };
  const b = { name: "b", tasks: ["check links"], category: "other" };
  const beforeForward = buildList([a, b]);
  const beforeReverse = buildList([b, a]);
  const afterForward = buildList([b]);
  const afterReverse = buildList([b]);

  assert.deepEqual(
    comparePublicBeltListTaskCategoryIntersections(beforeForward, afterForward),
    comparePublicBeltListTaskCategoryIntersections(beforeReverse, afterReverse),
  );
  assert.throws(
    () =>
      comparePublicBeltListTaskCategoryIntersections(
        JSON.stringify({ list_version: 2, belts: [] }),
        afterForward,
      ),
    /unsupported public belt list version/i,
  );
});
