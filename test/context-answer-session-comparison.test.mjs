import assert from "node:assert/strict";
import test from "node:test";
import {
  compareContextAnswerSessions,
  contextAnswerSessionComparisonNodes,
} from "../packages/picker/src/context-answer-session-comparison.ts";
import { createContextPromptFlow } from "../packages/picker/src/context-prompt-flow.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function flowFor(saved) {
  return createContextPromptFlow({
    async get() {
      return saved;
    },
    async set() {
      throw new Error("comparison must not write settings");
    },
    async skip() {
      throw new Error("comparison must not write settings");
    },
  });
}

const key = { agent: "codex", model: "shared-model" };

test("compares an agent report with the shared manual estimate", async () => {
  const flow = flowFor({ state: "set", tokens: 64_000 });
  const manual = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const reported = await flow.edit({
    key,
    report: { totalWindow: 128_000, freeSpace: null },
    personPresent: true,
  });

  const comparison = compareContextAnswerSessions(manual, reported);
  assert.equal(comparison.savedAnswer, "64,000 tokens (saved answer)");
  assert.deepEqual(
    comparison.sessions.map((item) => item.capacity),
    [64_000, 128_000],
  );
  assert.equal(
    comparison.sessions[0].measurementSource,
    "Saved user estimate; no agent measurement",
  );
  assert.equal(
    comparison.sessions[1].measurementSource,
    "Agent-reported total window at session start",
  );
  const rendered = renderNodes(contextAnswerSessionComparisonNodes(comparison));
  assert.match(rendered, /Shared saved answer.*64,000 tokens/);
  assert.match(rendered, /Capacity: 64,000 tokens \(estimate\)/);
  assert.match(
    rendered,
    /does not change either session&#39;s reported measurements/,
  );
  assert.doesNotMatch(rendered, /<form|<input|<button/);
});

test("shows different session usage histories as separate estimated free space", async () => {
  const flow = flowFor({ state: "set", tokens: 100_000 });
  const prior = (tokens) => ({
    available: { tokens: 100_000, basis: "total-window", estimate: false },
    items: [{ id: "skill:history", kind: "skill", tokens }],
  });
  const first = await flow.edit({
    key,
    report: { totalWindow: 100_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: prior(10_000),
  });
  const second = await flow.edit({
    key,
    report: { totalWindow: 100_000, freeSpace: null },
    personPresent: true,
    phase: "mid-session",
    previousContext: prior(35_000),
  });

  const comparison = compareContextAnswerSessions(first, second);
  assert.deepEqual(
    comparison.sessions.map((item) => item.availableSpace),
    [
      "Free space: 90000 tokens (estimate)",
      "Free space: 65000 tokens (estimate)",
    ],
  );
  assert.ok(comparison.sessions.every((item) => item.measurement.estimate));
  const rendered = renderNodes(contextAnswerSessionComparisonNodes(comparison));
  assert.match(rendered, /Free space: 90000 tokens \(estimate\)/);
  assert.match(rendered, /Free space: 65000 tokens \(estimate\)/);
});

test("preserves skipped saved answers and unknown versus reported zero", async () => {
  const flow = flowFor({ state: "skipped" });
  const unknown = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const zero = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: 0 },
    personPresent: true,
    phase: "mid-session",
  });

  const comparison = compareContextAnswerSessions(unknown, zero);
  assert.equal(comparison.savedAnswer, "Skipped");
  assert.equal(comparison.sessions[0].capacity, null);
  assert.equal(comparison.sessions[0].availableSpace, "Free space not known");
  assert.equal(comparison.sessions[1].capacity, 0);
  assert.equal(comparison.sessions[1].availableSpace, "Free space: 0 tokens");
  assert.equal(
    comparison.sessions[1].measurementSource,
    "Agent-reported free space, with resident items at measurement",
  );
});

test("rejects session snapshots with different model keys", async () => {
  const flow = flowFor({ state: "set", tokens: 64_000 });
  const first = await flow.edit({
    key,
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });
  const second = await flow.edit({
    key: { ...key, model: "other-model" },
    report: { totalWindow: null, freeSpace: null },
    personPresent: true,
  });

  assert.throws(
    () => compareContextAnswerSessions(first, second),
    /same agent and model key/,
  );
});
