import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { estimateItemSize } from "../../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../../packages/picker/src/score-warning.ts";
import { openSession } from "../../packages/server/src/session-state.ts";
import { fakeBackend, startFakeAgent } from "./fake-agent.mjs";
import { tempDir } from "./samples.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const EXAMPLES = [
  {
    count: 20,
    tokens: 900,
    context: { totalContext: 1_000_000 },
    score: "14.5",
    level: "good",
    label: "Good",
  },
  {
    count: 20,
    tokens: 300,
    context: { totalContext: 200_000 },
    score: "17.5",
    level: "good",
    label: "Good",
  },
  {
    count: 20,
    tokens: 900,
    context: { totalContext: 200_000 },
    score: "32.5",
    level: "warning",
    label: "Warning",
  },
  {
    count: 20,
    tokens: 300,
    context: { totalContext: 32_000 },
    score: "56.9",
    level: "slow-down",
    label: "Slow down",
  },
  {
    count: 20,
    tokens: 900,
    context: { freeContext: 60_000 },
    score: "85",
    level: "strong-warning",
    label: "Strong warning",
  },
];

function toolItems(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function makeToolLoads(count, chars) {
  const shown = "x".repeat(chars);
  return Array.from({ length: count }, (_, index) => ({
    kind: "tool",
    server: "example",
    name: `tool-${index + 1}`,
    shown,
  }));
}

function scoreSessionState(state, context) {
  const loadedKeys = new Set(
    Object.values(state.loads)
      .flat()
      .map((item) =>
        item.kind === "tool"
          ? `tool:${item.server}/${item.name}`
          : `skill:${item.name}`,
      ),
  );
  const items = Object.entries(state.inContext).map(([key, entry]) => ({
    kind: entry.kind,
    tokens: entry.tokens,
    loaded: loadedKeys.has(key),
    inContext: true,
  }));
  return calculateLoadScore({ items, ...context });
}

test("the five examples give the table's scores", () => {
  for (const example of EXAMPLES) {
    const score = calculateLoadScore({
      items: toolItems(example.count, example.tokens),
      ...example.context,
    });
    assert.equal(score.display, example.score);
    assert.equal(score.level, example.level);

    const warning = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    assert.equal(warning.score, example.score);
    assert.equal(warning.level, example.level);
    assert.equal(warning.label, example.label);

    const text = scoreWarningText(warning);
    assert.ok(text.includes(example.score));
    assert.ok(text.includes(example.label));
  }
});

test("the documented table agrees", async () => {
  const decisions = await readFile(
    path.join(repoRoot, "docs/decisions.md"),
    "utf8",
  );
  const section = decisions.split("## Rounding the Load Score")[1];
  assert.ok(section, "Rounding the Load Score section is missing");

  const tableLines = section
    .split(/\r?\n/)
    .filter((line) => line.startsWith("|"))
    .slice(2);
  assert.equal(tableLines.length, EXAMPLES.length);

  const documentedScores = tableLines.map((line) => {
    const cells = line.split("|").map((cell) => cell.trim());
    return cells[3];
  });
  const calculatedScores = EXAMPLES.map(
    (example) =>
      calculateLoadScore({
        items: toolItems(example.count, example.tokens),
        ...example.context,
      }).display,
  );

  assert.deepEqual(documentedScores, calculatedScores);
});

test("real item text gives the same score", async (t) => {
  const root = await tempDir(t);
  const tools = makeToolLoads(20, 3_600);
  for (const tool of tools) {
    assert.equal(tool.shown.length, 3_600);
    assert.equal(estimateItemSize(tool.shown), 900);
  }

  const backend = fakeBackend({ loads: { "example-belt": tools } });
  const agent = await startFakeAgent({
    agent: "claude-code",
    backend,
    root,
    sessionId: "example-load-session",
  });

  const loaded = await agent.call("load", { name: "example-belt" });
  assert.equal(loaded.isError, false);

  const { state } = await openSession(root, "example-load-session");
  assert.equal(Object.keys(state.inContext).length, 20);

  const score = scoreSessionState(state, { totalContext: 200_000 });
  assert.equal(score.itemCount, 20);
  assert.equal(score.tokensUsed, 18_000);
  assert.equal(score.display, "32.5");
  assert.equal(score.level, "warning");
});

test("the strong warning needs a click from a person", () => {
  const strong = EXAMPLES[4];
  const score = calculateLoadScore({
    items: toolItems(strong.count, strong.tokens),
    ...strong.context,
  });
  assert.equal(score.display, "85");
  assert.equal(score.level, "strong-warning");

  const withPerson = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  assert.equal(withPerson.confirm, "click");
  assert.equal(mayLoad(withPerson, false), false);
  assert.equal(mayLoad(withPerson, true), true);

  const alone = describeScore(score, {
    estimate: false,
    personPresent: false,
  });
  assert.equal(alone.confirm, "waiting");
  assert.equal(mayLoad(alone, false), false);
  assert.equal(mayLoad(alone, true), false);
});

test("the other levels never block", () => {
  for (const example of EXAMPLES.slice(0, 4)) {
    const score = calculateLoadScore({
      items: toolItems(example.count, example.tokens),
      ...example.context,
    });
    for (const personPresent of [true, false]) {
      const warning = describeScore(score, {
        estimate: false,
        personPresent,
      });
      assert.equal(warning.confirm, "none");
      assert.equal(mayLoad(warning, false), true);
      assert.equal(mayLoad(warning, true), true);
    }
  }
});

test("loading less gets under the limit without a click", () => {
  const atLimit = calculateLoadScore({
    items: toolItems(18, 900),
    freeContext: 60_000,
  });
  assert.equal(atLimit.display, "76.5");
  assert.equal(atLimit.level, "strong-warning");
  assert.equal(
    mayLoad(
      describeScore(atLimit, { estimate: false, personPresent: false }),
      false,
    ),
    false,
  );

  const underLimit = calculateLoadScore({
    items: toolItems(17, 900),
    freeContext: 60_000,
  });
  assert.equal(underLimit.display, "72.3");
  assert.equal(underLimit.level, "slow-down");

  const warningAlone = describeScore(underLimit, {
    estimate: false,
    personPresent: false,
  });
  assert.equal(warningAlone.confirm, "none");
  assert.equal(mayLoad(warningAlone, false), true);
});

test("unloaded tools that stay in context still count", async (t) => {
  const root = await tempDir(t);
  const backend = fakeBackend({
    loads: { "heavy-belt": makeToolLoads(20, 3_600) },
  });
  const agent = await startFakeAgent({
    agent: "codex",
    backend,
    root,
    sessionId: "unload-session",
  });

  const loaded = await agent.call("load", { name: "heavy-belt" });
  assert.equal(loaded.isError, false);

  const before = (await openSession(root, "unload-session")).state;
  const beforeScore = scoreSessionState(before, { freeContext: 60_000 });
  assert.equal(beforeScore.display, "85");
  assert.equal(beforeScore.level, "strong-warning");

  const unloaded = await agent.call("unload", { name: "heavy-belt" });
  assert.equal(unloaded.isError, false);

  const after = (await openSession(root, "unload-session")).state;
  assert.deepEqual(after.loads, {});
  assert.equal(Object.keys(after.inContext).length, 20);

  const afterScore = scoreSessionState(after, { freeContext: 60_000 });
  assert.equal(afterScore.display, "85");
  assert.equal(afterScore.level, "strong-warning");

  const fresh = (await openSession(root, "fresh-session")).state;
  assert.deepEqual(fresh.loads, {});
  assert.deepEqual(fresh.inContext, {});

  const freshScore = scoreSessionState(fresh, { freeContext: 60_000 });
  assert.equal(freshScore.itemCount, 0);
  assert.equal(freshScore.tokensUsed, 0);
  assert.equal(freshScore.display, "0");
  assert.equal(freshScore.level, "good");
});

test("an unknown size gives no score, not zero", () => {
  const score = calculateLoadScore({ items: toolItems(20, 900) });
  assert.equal(score.contextCapacity, null);
  assert.equal(score.percentUsed, null);
  assert.equal(score.rawScore, null);
  assert.equal(score.display, "unknown");
  assert.equal(score.level, null);

  const warning = describeScore(score, {
    estimate: false,
    personPresent: false,
  });
  assert.equal(warning.score, "unknown");
  assert.equal(warning.level, null);
  assert.equal(warning.label, "Unknown");
  assert.equal(warning.symbol, "?");
  assert.equal(warning.confirm, "none");

  const text = scoreWarningText(warning);
  assert.ok(text.includes("unknown"));
  assert.ok(text.includes("Unknown"));
  assert.match(text, /no score/i);
});
