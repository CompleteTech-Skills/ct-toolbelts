import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  searchIndex,
  searchIndexWithEvidence,
} from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

function makeBeltFile({ name, version = "1.0.0", description, tasks }) {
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

function buildAndParse(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok ? "" : built.problems.map((p) => p.message).join("; "),
  );
  const entries = parsePublicBeltList(built.text);
  const roundtrip = diagnosePublicListTaskRoundtrip(files);
  return { built, entries, roundtrip };
}

test("task roundtrip diagnostics match parsePublicBeltList and searchIndex for fallback tags", () => {
  const files = [
    makeBeltFile({
      name: "alpha-kit",
      description: "Offline fixture belt for alpha checks.",
      tasks: ["triage", "Audit manifests", "verify schemas"],
    }),
    makeBeltFile({
      name: "bravo-kit",
      description: "Offline fixture belt for bravo checks.",
      tasks: ["   compare   snapshots ", "compare snapshots", "summarize"],
    }),
    makeBeltFile({
      name: "charlie-kit",
      description: "Offline fixture belt for charlie checks.",
      tasks: ["lint links", "inspect logs"],
    }),
  ];

  const { entries, roundtrip } = buildAndParse(files);

  // Roundtrip diagnostics and actual parsePublicBeltList output agree completely.
  assert.deepEqual(roundtrip.entries, entries);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ["alpha-kit", "bravo-kit", "charlie-kit"],
  );

  // Only valid verb+object phrases become structured tasks.
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  assert.deepEqual(byName.get("alpha-kit").tasks.value, [
    { verb: "verify", object: "schemas" },
  ]);
  assert.deepEqual(byName.get("alpha-kit").sourceTags, [
    "triage",
    "Audit manifests",
  ]);

  assert.deepEqual(byName.get("bravo-kit").tasks.value, [
    { verb: "compare", object: "snapshots" },
    { verb: "compare", object: "snapshots" },
  ]);
  assert.deepEqual(byName.get("bravo-kit").sourceTags, ["summarize"]);

  assert.deepEqual(byName.get("charlie-kit").tasks.value, [
    { verb: "lint", object: "links" },
    { verb: "inspect", object: "logs" },
  ]);
  assert.equal(byName.get("charlie-kit").sourceTags, undefined);

  assert.deepEqual(roundtrip.diagnostics, [
    {
      kind: "task-not-converted",
      file: "belts/alpha-kit.yaml",
      belt: "alpha-kit",
      taskIndex: 1,
      task: "triage",
      retainedAs: "source-tag",
    },
    {
      kind: "task-not-converted",
      file: "belts/alpha-kit.yaml",
      belt: "alpha-kit",
      taskIndex: 2,
      task: "Audit manifests",
      retainedAs: "source-tag",
    },
    {
      kind: "task-wording-changed",
      file: "belts/bravo-kit.yaml",
      belt: "bravo-kit",
      taskIndex: 1,
      task: "   compare   snapshots ",
      converted: "compare snapshots",
    },
    {
      kind: "task-not-converted",
      file: "belts/bravo-kit.yaml",
      belt: "bravo-kit",
      taskIndex: 3,
      task: "summarize",
      retainedAs: "source-tag",
    },
  ]);

  // Every fallback label retained as a source-tag finds its owning belt through text search,
  // carries tag evidence (not task evidence), and is excluded by task filter.
  const notConverted = roundtrip.diagnostics.filter(
    (diagnostic) => diagnostic.kind === "task-not-converted",
  );
  assert.equal(notConverted.length, 3);

  for (const diagnostic of notConverted) {
    assert.equal(diagnostic.retainedAs, "source-tag");
    const expectedEntry = byName.get(diagnostic.belt);
    assert.ok(expectedEntry.sourceTags.includes(diagnostic.task));

    const { result, evidence } = searchIndexWithEvidence(entries, {
      text: diagnostic.task,
    });
    assert.equal(result.total, 1, `expected 1 hit for "${diagnostic.task}"`);
    assert.equal(result.hits[0].id, expectedEntry.id);
    assert.ok(
      result.hits[0].matched.length > 0,
      `expected matched evidence for "${diagnostic.task}"`,
    );
    assert.ok(
      result.hits[0].matched.every((match) => match.field === "tag"),
      `expected only tag matches for "${diagnostic.task}", got ${JSON.stringify(result.hits[0].matched)}`,
    );
    assert.deepEqual(evidence, [
      { id: expectedEntry.id, matched: result.hits[0].matched },
    ]);

    // Task filter alone must not match a fallback source tag.
    const filterOnly = searchIndex(entries, {
      filters: { task: diagnostic.task },
    });
    assert.equal(
      filterOnly.total,
      0,
      `expected task filter not to match fallback tag "${diagnostic.task}"`,
    );

    // Combining text + task filter reports the owning belt as hidden by task.
    const combined = searchIndex(entries, {
      text: diagnostic.task,
      filters: { task: diagnostic.task },
    });
    assert.equal(combined.total, 0);
    assert.equal(combined.hidden.total, 1);
    assert.equal(combined.hidden.best[0].id, expectedEntry.id);
    assert.deepEqual(combined.hidden.best[0].hiddenBy, ["task"]);
  }

  // Conventional verb+object tasks match via task filter with task evidence (not tag evidence).
  const taskFilterCases = [
    {
      belt: "alpha-kit",
      phrase: "verify schemas",
      words: ["verify", "schemas"],
    },
    {
      belt: "bravo-kit",
      phrase: "compare snapshots",
      words: ["compare", "snapshots"],
    },
    { belt: "charlie-kit", phrase: "lint links", words: ["lint", "links"] },
  ];

  for (const { belt, phrase, words } of taskFilterCases) {
    const expectedEntry = byName.get(belt);
    const { result, evidence } = searchIndexWithEvidence(entries, {
      filters: { task: phrase },
    });
    assert.equal(result.total, 1, `expected 1 task-filter hit for "${phrase}"`);
    assert.equal(result.hits[0].id, expectedEntry.id);
    assert.deepEqual(
      result.hits[0].matched,
      words.map((word) => ({ field: "task", word })),
    );
    assert.deepEqual(evidence, [
      { id: expectedEntry.id, matched: result.hits[0].matched },
    ]);
  }
});

test("rewording fallback tasks removes obsolete tags and shifts matches to task filter", () => {
  const beforeFiles = [
    makeBeltFile({
      name: "delta-kit",
      version: "1.0.0",
      description: "Offline fixture belt for delta checks.",
      tasks: ["triage", "Inspect headers", "check footnotes"],
    }),
    makeBeltFile({
      name: "echo-kit",
      version: "1.0.0",
      description: "Offline fixture belt for echo checks.",
      tasks: ["validate routes"],
    }),
  ];

  const afterFiles = [
    makeBeltFile({
      name: "delta-kit",
      version: "1.1.0",
      description: "Offline fixture belt for delta checks.",
      tasks: ["triage tickets", "inspect headers", "check footnotes"],
    }),
    makeBeltFile({
      name: "echo-kit",
      version: "1.0.0",
      description: "Offline fixture belt for echo checks.",
      tasks: ["validate routes"],
    }),
  ];

  const before = buildAndParse(beforeFiles);
  assert.deepEqual(before.roundtrip.entries, before.entries);
  assert.equal(
    before.roundtrip.diagnostics.filter((d) => d.kind === "task-not-converted")
      .length,
    2,
  );
  assert.deepEqual(
    before.entries.find((e) => e.name === "delta-kit").sourceTags,
    ["triage", "Inspect headers"],
  );
  assert.equal(searchIndex(before.entries, { text: "triage" }).total, 1);
  assert.equal(
    searchIndex(before.entries, { text: "Inspect headers" }).total,
    1,
  );

  // Repeat after wording change: obsolete fallback tags disappear and structured task filters match.
  const after = buildAndParse(afterFiles);
  assert.deepEqual(after.roundtrip.entries, after.entries);
  assert.deepEqual(after.roundtrip.diagnostics, []);

  const deltaAfter = after.entries.find((e) => e.name === "delta-kit");
  assert.equal(deltaAfter.sourceTags, undefined);
  assert.deepEqual(deltaAfter.tasks.value, [
    { verb: "triage", object: "tickets" },
    { verb: "inspect", object: "headers" },
    { verb: "check", object: "footnotes" },
  ]);

  // "triage" still matches the new structured task field, NOT tag.
  const triageAfter = searchIndexWithEvidence(after.entries, {
    text: "triage",
  });
  assert.equal(triageAfter.result.total, 1);
  assert.equal(triageAfter.result.hits[0].id, deltaAfter.id);
  assert.deepEqual(triageAfter.result.hits[0].matched, [
    { field: "task", word: "triage" },
  ]);
  assert.deepEqual(triageAfter.evidence, [
    { id: deltaAfter.id, matched: [{ field: "task", word: "triage" }] },
  ]);

  // "inspect headers" is now a structured task match under task filter, with no tag matches.
  const inspectAfter = searchIndexWithEvidence(after.entries, {
    filters: { task: "inspect headers" },
  });
  assert.equal(inspectAfter.result.total, 1);
  assert.equal(inspectAfter.result.hits[0].id, deltaAfter.id);
  assert.deepEqual(inspectAfter.result.hits[0].matched, [
    { field: "task", word: "inspect" },
    { field: "task", word: "headers" },
  ]);
  assert.equal(
    inspectAfter.result.hits[0].matched.some((match) => match.field === "tag"),
    false,
  );

  // Verify the previous literal fallback-tag word vanishes completely when replaced by unrelated wording.
  const replacedFiles = [
    makeBeltFile({
      name: "delta-kit",
      version: "1.2.0",
      description: "Offline fixture belt for delta checks.",
      tasks: ["review outlines", "inspect headers", "check footnotes"],
    }),
    makeBeltFile({
      name: "echo-kit",
      version: "1.0.0",
      description: "Offline fixture belt for echo checks.",
      tasks: ["validate routes"],
    }),
  ];
  const replaced = buildAndParse(replacedFiles);
  assert.deepEqual(replaced.roundtrip.entries, replaced.entries);
  assert.deepEqual(replaced.roundtrip.diagnostics, []);
  assert.equal(searchIndex(replaced.entries, { text: "triage" }).total, 0);
  assert.equal(
    searchIndex(replaced.entries, { filters: { task: "triage" } }).total,
    0,
  );
  assert.equal(
    searchIndex(replaced.entries, { filters: { task: "review outlines" } })
      .total,
    1,
  );
});
