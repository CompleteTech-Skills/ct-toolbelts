import assert from "node:assert/strict";
import test from "node:test";
import { compareCodeModeRuns } from "../experiments/code-mode-runs.ts";

function run(overrides = {}) {
  return {
    agent: "Claude Code",
    version: "1.0.0",
    observedBuiltInContextSavings: "loads tool definitions on demand",
    job: "search",
    belt: "small-belt",
    beltSize: "small",
    mode: "normal",
    totalTokens: 100,
    completed: true,
    errors: 0,
    elapsedMs: 1000,
    ...overrides,
  };
}

test("compares matching runs by agent version and job, split by belt size", () => {
  const rows = [
    run(),
    run({ mode: "code", totalTokens: 80, elapsedMs: 900 }),
    run({
      job: "large task",
      belt: "large-belt",
      beltSize: "large",
      totalTokens: 300,
    }),
    run({
      job: "large task",
      belt: "large-belt",
      beltSize: "large",
      mode: "code",
      totalTokens: 350,
      completed: false,
      errors: 1,
      elapsedMs: 1800,
    }),
    run({ agent: "Codex", version: "2.0", job: "codex task", totalTokens: 90 }),
    run({
      agent: "Codex",
      version: "2.0",
      job: "codex task",
      mode: "code",
      totalTokens: 90,
    }),
    run({ agent: "Pi", version: "3.0", job: "pi task", totalTokens: 120 }),
    run({
      agent: "Pi",
      version: "3.0",
      job: "pi task",
      mode: "code",
      totalTokens: 60,
    }),
    run({
      agent: "Antigravity",
      version: "4.0",
      job: "ag task",
      totalTokens: 50,
    }),
    run({
      agent: "Antigravity",
      version: "4.0",
      job: "ag task",
      mode: "code",
      totalTokens: 70,
    }),
  ];

  const result = compareCodeModeRuns(rows);
  const large = result.summaries.find(
    (summary) =>
      summary.agent === "Claude Code" && summary.beltSize === "large",
  );
  const smallClaude = result.summaries.find(
    (summary) =>
      summary.agent === "Claude Code" && summary.beltSize === "small",
  );
  assert.equal(smallClaude.version, "1.0.0");
  assert.equal(smallClaude.pairedTokenDifference, 20);
  assert.equal(smallClaude.tokenEffect, "decreased");
  assert.equal(smallClaude.normal.completedJobs, 1);
  assert.equal(smallClaude.code.elapsedMs, 900);
  assert.equal(large.pairedTokenDifference, -50);
  assert.equal(large.tokenEffect, "increased");
  assert.equal(large.code.completedJobs, 0);
  assert.equal(large.code.errors, 1);
  assert.equal(large.code.totalTokens, 350);
  assert.equal(result.pairs.length, 5);
  assert.equal(
    result.pairs[0].observedBuiltInContextSavings,
    "loads tool definitions on demand",
  );
  assert.equal(
    result.pairs.find((pair) => pair.agent === "Codex").tokenEffect,
    "unchanged",
  );
  assert.equal(
    result.pairs.find((pair) => pair.agent === "Antigravity").tokenEffect,
    "increased",
  );
});

test("keeps versions separate and lists each incomplete pair without counting it as a gain", () => {
  const rows = [
    run({ version: "1.0", totalTokens: 100 }),
    run({ version: "2.0", mode: "code", totalTokens: 1 }),
    run({ job: "normal only", totalTokens: 40 }),
    run({ job: "code only", mode: "code", totalTokens: 5 }),
  ];
  const result = compareCodeModeRuns(rows);

  assert.equal(result.pairs.length, 4);
  assert.equal(result.pairs[0].tokenDifference, null);
  assert.equal(result.pairs[1].tokenDifference, null);
  assert.deepEqual(
    result.missingPairs
      .map(({ job, missingMode }) => [job, missingMode])
      .sort(([jobA, modeA], [jobB, modeB]) =>
        `${jobA}:${modeA}`.localeCompare(`${jobB}:${modeB}`),
      ),
    [
      ["code only", "normal"],
      ["normal only", "code"],
      ["search", "code"],
      ["search", "normal"],
    ],
  );
  assert.ok(
    result.summaries.every((summary) => summary.pairedTokenDifference === null),
  );
});

test("does not mix measured totals with optional load estimates", () => {
  const result = compareCodeModeRuns([
    run({ totalTokens: 200, loadEstimateTokens: 10 }),
    run({ mode: "code", totalTokens: 150, loadEstimateTokens: 5 }),
  ]);
  const summary = result.summaries[0];

  assert.equal(summary.normal.totalTokens, 200);
  assert.equal(summary.code.totalTokens, 150);
  assert.equal(summary.pairedTokenDifference, 50);
  assert.deepEqual(summary.loadEstimates, { normal: 10, code: 5 });
});

test("rejects repeated runs for the same mode regardless of input order", () => {
  const normal100 = run({ totalTokens: 100 });
  const normal50 = run({ totalTokens: 50 });
  const code90 = run({ mode: "code", totalTokens: 90 });

  for (const rows of [
    [normal100, normal50, code90],
    [normal50, normal100, code90],
  ]) {
    assert.throws(
      () => compareCodeModeRuns(rows),
      /repeated normal run for agent Claude Code, version 1\.0\.0, job search, belt small-belt, size small/,
    );
  }
});
