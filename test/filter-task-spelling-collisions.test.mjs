import assert from "node:assert/strict";
import test from "node:test";
import { describeTaskFilterChoices } from "../packages/picker/src/filter-task-spelling-collisions.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";

function entry(id, name, task, options = {}) {
  return {
    id,
    name,
    kind: { value: options.kind ?? "skill", origin: "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "prepare", object: task }],
      origin: options.taskOrigin ?? "stated",
    },
    category: { value: options.category ?? "security", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function choiceFor(choices, label) {
  return choices.find((choice) => choice.labels.includes(label));
}

test("describes spacing and Unicode lookalikes using actual result identity", () => {
  const composed = "café files";
  const decomposed = "cafe\u0301 files";
  const entries = [
    entry("space-one", "Spacing One", "alpha beta", {
      taskOrigin: "worked-out",
    }),
    entry("space-two", "Spacing Two", "alpha  beta", { kind: "tool" }),
    entry("unicode-one", "Unicode One", composed, { kind: "belt" }),
    entry("unicode-two", "Unicode Two", decomposed, {
      taskOrigin: "worked-out",
    }),
  ];

  const choices = describeTaskFilterChoices(entries);
  const singleSpace = choiceFor(choices, "prepare alpha beta");
  const doubleSpace = choiceFor(choices, "prepare alpha  beta");
  const nfc = choiceFor(choices, `prepare ${composed}`);
  const nfd = choiceFor(choices, `prepare ${decomposed}`);

  assert.deepEqual(singleSpace.resultIds, ["space-one"]);
  assert.deepEqual(doubleSpace.resultIds, ["space-two"]);
  assert.deepEqual(nfc.resultIds, ["unicode-one"]);
  assert.deepEqual(nfd.resultIds, ["unicode-two"]);
  for (const choice of [singleSpace, doubleSpace, nfc, nfd]) {
    assert.equal(choice.ambiguous, true);
    assert.match(choice.description, /1 result/);
    assert.match(
      choice.description,
      /\((skill|tool|belt); (inferred task|task stated by the source)\)/,
    );
  }
  assert.match(singleSpace.description, /Spacing One \(skill; inferred task\)/);
  assert.match(
    doubleSpace.description,
    /Spacing Two \(tool; task stated by the source\)/,
  );
  assert.match(
    nfc.description,
    /Unicode One \(belt; task stated by the source\)/,
  );
  assert.match(nfd.description, /Unicode Two \(skill; inferred task\)/);
});

test("groups case-only labels and retains the exact submitted task spelling", () => {
  const entries = [
    entry("first", "First", "alpha beta"),
    entry("second", "Second", "ALPHA BETA", { kind: "tool" }),
  ];
  const submitted = "Prepare ALPHA BETA";
  const choices = describeTaskFilterChoices(entries, { task: submitted });

  assert.equal(choices.length, 1);
  assert.deepEqual(choices[0].labels, [
    "prepare alpha beta",
    "prepare ALPHA BETA",
  ]);
  assert.equal(choices[0].value, submitted);
  assert.deepEqual(
    applyIndexFilters(entries, { task: choices[0].value }).map(({ id }) => id),
    ["first", "second"],
  );
  assert.equal(choices[0].ambiguous, false);
});

test("keeps equal-count choices distinct and applies active category filters", () => {
  const entries = [
    entry("security", "Security Match", "alpha beta", { category: "security" }),
    entry("infra-regular", "Infrastructure Regular", "alpha beta", {
      category: "infrastructure",
      kind: "tool",
    }),
    entry("security-double", "Security Double", "alpha  beta", {
      category: "security",
      kind: "belt",
    }),
    entry("infra-double", "Infrastructure Double", "alpha  beta", {
      category: "infrastructure",
      kind: "tool",
    }),
  ];

  const all = describeTaskFilterChoices(entries);
  const regular = choiceFor(all, "prepare alpha beta");
  const doubled = choiceFor(all, "prepare alpha  beta");
  assert.equal(regular.count, doubled.count);
  assert.notDeepEqual(regular.resultIds, doubled.resultIds);
  assert.equal(regular.ambiguous, true);
  assert.equal(doubled.ambiguous, true);

  const restricted = describeTaskFilterChoices(entries, {
    category: "security",
  });
  assert.deepEqual(choiceFor(restricted, "prepare alpha beta").resultIds, [
    "security",
  ]);
  assert.deepEqual(choiceFor(restricted, "prepare alpha  beta").resultIds, [
    "security-double",
  ]);
  assert.equal(choiceFor(restricted, "prepare alpha beta").count, 1);
  assert.equal(choiceFor(restricted, "prepare alpha  beta").count, 1);
});

test("refresh recomputes choices and clears an ambiguity when matches converge", () => {
  const initial = [
    entry("one", "Original One", "alpha beta"),
    entry("two", "Original Two", "alpha  beta", { kind: "tool" }),
  ];
  assert.equal(
    describeTaskFilterChoices(initial).every(({ ambiguous }) => ambiguous),
    true,
  );

  const refreshed = [
    entry("same", "Refreshed Shared Result", "unused", {
      tasks: [
        { verb: "prepare", object: "alpha beta" },
        { verb: "prepare", object: "alpha  beta" },
      ],
    }),
  ];
  const choices = describeTaskFilterChoices(refreshed);
  assert.equal(
    choices.every(({ ambiguous }) => !ambiguous),
    true,
  );
  assert.deepEqual(choiceFor(choices, "prepare alpha beta").resultIds, [
    "same",
  ]);
  assert.deepEqual(choiceFor(choices, "prepare alpha  beta").resultIds, [
    "same",
  ]);
  assert.match(
    choiceFor(choices, "prepare alpha beta").description,
    /Refreshed Shared Result/,
  );
  assert.doesNotMatch(
    choiceFor(choices, "prepare alpha beta").description,
    /Original One/,
  );
});
