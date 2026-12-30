import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const initialItems = [
  { id: "skill:large", kind: "skill", name: "Large Guide", tokens: 800 },
  { id: "tool:medium", kind: "tool", name: "Medium Tool", tokens: 500 },
  { id: "skill:small", kind: "skill", name: "Small Guide", tokens: 200 },
  { id: "tool:last", kind: "tool", name: "Last Tool", tokens: 100 },
];

const rowIds = (html) =>
  [...html.matchAll(/name="item" value="([^"]+)"/g)].map((match) => match[1]);

function snapshot(loaded, staying) {
  const score = calculateLoadScore({
    totalContext: 10_000,
    items: [
      ...loaded.map((item) => ({ ...item, loaded: true, inContext: true })),
      ...staying.map((item) => ({ ...item, loaded: false, inContext: true })),
    ],
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, { estimate: false, personPresent: true }),
  };
}

async function runEnding(retainLast) {
  let loaded = initialItems.map((item) => ({ ...item }));
  let staying = [];
  let readCount = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      readCount += 1;
      return snapshot(loaded, staying);
    },
    async unload(id) {
      unloadCalls.push(id);
      const [item] = loaded.filter((row) => row.id === id);
      assert.ok(item, `adapter received currently loaded item ${id}`);
      loaded = loaded.filter((row) => row.id !== id);
      if (retainLast && id === "tool:last") staying = [item];
      return { ok: true };
    },
  };

  const expected = [
    {
      id: "skill:large",
      loaded: ["tool:medium", "skill:small", "tool:last"],
      staying: [],
      score: "21.5",
    },
    {
      id: "tool:medium",
      loaded: ["skill:small", "tool:last"],
      staying: [],
      score: "8.5",
    },
    { id: "skill:small", loaded: ["tool:last"], staying: [], score: "3" },
    {
      id: "tool:last",
      loaded: [],
      staying: retainLast ? ["tool:last"] : [],
      score: retainLast ? "3" : "0",
    },
  ];

  for (const step of expected) {
    const before = snapshot(loaded, staying);
    assert.deepEqual(
      before.loaded.map((row) => row.id),
      [...loaded].sort((a, b) => b.tokens - a.tokens).map((row) => row.id),
    );
    assert.equal(
      before.warning.score,
      calculateLoadScore({
        totalContext: 10_000,
        items: [
          ...loaded.map((item) => ({ ...item, loaded: true, inContext: true })),
          ...staying.map((item) => ({
            ...item,
            loaded: false,
            inContext: true,
          })),
        ],
      }).display,
    );

    const view = await handleUnload(
      { item: [step.id] },
      {
        ...deps,
        async read() {
          readCount += 1;
          return snapshot(loaded, staying);
        },
      },
    );
    const html = renderNodes(view.body);

    assert.deepEqual(unloadCalls.at(-1), step.id);
    assert.deepEqual(rowIds(html), step.loaded);
    assert.equal(snapshot(loaded, staying).warning.score, step.score);
    assert.match(html, new RegExp(`${step.score}\\b`));
    assert.doesNotMatch(
      html,
      new RegExp(
        `Unload ${step.id === "skill:large" ? "Large Guide" : step.id === "tool:medium" ? "Medium Tool" : step.id === "skill:small" ? "Small Guide" : "Last Tool"}`,
      ),
    );
    if (step.loaded.length === 0) {
      assert.match(html, /No loaded items\./);
      assert.equal(rowIds(html).length, 0);
    }
    if (step.staying.length > 0) {
      assert.match(view.announcement, /Still counting: Last Tool\./);
      assert.match(html, /Unloaded, but still counting/);
      assert.match(html, /tool: Last Tool — about 100 tokens/);
    }
  }

  assert.deepEqual(
    unloadCalls,
    initialItems.map((item) => item.id),
  );
  assert.equal(readCount, expected.length * 2);

  if (retainLast) {
    const previousScore = snapshot(loaded, staying).warning.score;
    const refreshed = await handleUnload(
      { action: [REFRESH_LOADED_ITEMS_ACTION] },
      deps,
    );
    const html = renderNodes(refreshed.body);
    assert.equal(snapshot(loaded, staying).warning.score, previousScore);
    assert.match(html, /Loaded items and score refreshed/);
    assert.match(html, /No loaded items\./);
    assert.match(html, /Unloaded, but still counting/);
    assert.match(html, /tool: Last Tool — about 100 tokens/);
    assert.equal(rowIds(html).length, 0);
    assert.doesNotMatch(html, /<button\b[^>]*>Unload/);
    assert.match(refreshed.announcement, /Loaded items and score refreshed/);
    assert.equal(readCount, expected.length * 2 + 1);
  }
}

test("unloading a mixed session to no actionable rows recalculates score and preserves retained costs", async (t) => {
  await t.test("final definition leaves context", async () => {
    await runEnding(false);
  });
  await t.test(
    "final definition stays in context through an extra refresh",
    async () => {
      await runEnding(true);
    },
  );
});
