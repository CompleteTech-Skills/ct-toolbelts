import test from "node:test";
import assert from "node:assert/strict";
import { beltView, readLoadRequest } from "../packages/picker/src/belt-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedBeltView } from "../packages/picker/src/retained-belt-preview.ts";

const warning = {
  score: 12,
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
};

function makeInput() {
  return {
    requestId: "request-1",
    name: "Build belt",
    items: [
      {
        id: "belt-skill-1",
        kind: "skill",
        name: "Formatter",
        provider: "example",
        trust: "Known",
        tokens: 300,
      },
      {
        id: "belt-tool-1",
        kind: "tool",
        name: "Formatter",
        provider: "example",
        trust: "Known",
        tokens: 200,
      },
      {
        id: "belt-unavailable",
        kind: "skill",
        name: "Unavailable skill",
        provider: null,
        trust: "Unknown",
        tokens: null,
        unavailable: "Source is unavailable",
      },
      {
        id: "belt-other",
        kind: "tool",
        name: "Unrelated tool",
        provider: null,
        trust: "Unknown",
        tokens: 100,
      },
    ],
    warning,
  };
}

const skillUsage = {
  id: "usage:skill:Formatter",
  kind: "skill",
  name: "Formatter",
  tokens: 850,
};
const toolUsage = {
  id: "usage:tool:server:Formatter",
  kind: "tool",
  name: "Formatter",
  tokens: 450,
};
const unrelatedUsage = {
  id: "usage:unrelated",
  kind: "tool",
  name: "Unrelated tool",
  tokens: 100,
};

test("marks explicitly mapped retained belt members and keeps new-session action separate", () => {
  const input = makeInput();
  const result = composeRetainedBeltView({
    beltInput: input,
    retainedSnapshot: { staying: [skillUsage, toolUsage, unrelatedUsage] },
    beltItemToUsageIds: new Map([
      ["belt-skill-1", skillUsage.id],
      ["belt-tool-1", toolUsage.id],
      ["belt-unavailable", skillUsage.id],
    ]),
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.matched.map(({ beltItemId, usageId }) => [beltItemId, usageId]),
    [
      ["belt-skill-1", skillUsage.id],
      ["belt-tool-1", toolUsage.id],
    ],
  );
  assert.deepEqual(
    result.retainedItems.map(({ id }) => id),
    [skillUsage.id, toolUsage.id],
  );

  const html = renderNodes(result.view.body);
  assert.match(html, /belt-retained-0/);
  assert.match(html, /belt-retained-1/);
  assert.doesNotMatch(html, /belt-retained-2/);
  assert.doesNotMatch(html, /belt-retained-3/);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Unavailable: Source is unavailable/);
  assert.equal((html.match(/value="new-session"/g) ?? []).length, 1);

  const loadForm = beltView(input);
  const load = readLoadRequest(
    {
      request: [input.requestId],
      item: ["belt-skill-1", "belt-tool-1", "belt-other"],
    },
    input,
  );
  assert.deepEqual(load, {
    ok: true,
    items: ["belt-skill-1", "belt-tool-1", "belt-other"],
  });
  assert.equal(
    renderNodes(loadForm.body).includes('value="new-session"'),
    false,
  );
});

test("uses unsupported new-session guidance without adding a new-session action", () => {
  const input = makeInput();
  const result = composeRetainedBeltView({
    beltInput: input,
    retainedSnapshot: { staying: [skillUsage] },
    beltItemToUsageIds: { "belt-skill-1": skillUsage.id },
    newSession: {
      supported: false,
      reason: "This agent cannot start one here.",
    },
  });
  const html = renderNodes(result.view.body);
  assert.match(html, /This agent cannot start one here\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /value="new-session"/);
});

test("a refreshed snapshot clears member marks and the new-session offer", () => {
  const beltInput = makeInput();
  const beltItemToUsageIds = { "belt-skill-1": skillUsage.id };
  const before = composeRetainedBeltView({
    beltInput,
    retainedSnapshot: { staying: [skillUsage] },
    beltItemToUsageIds,
    newSession: { supported: true },
  });
  assert.match(renderNodes(before.view.body), /belt-retained-0/);

  const after = composeRetainedBeltView({
    beltInput,
    retainedSnapshot: { staying: [] },
    beltItemToUsageIds,
    newSession: { supported: true },
  });
  const html = renderNodes(after.view.body);
  assert.deepEqual(after.matched, []);
  assert.deepEqual(after.retainedItems, []);
  assert.doesNotMatch(html, /belt-retained-/);
  assert.doesNotMatch(html, /Still in the conversation/);
  assert.doesNotMatch(html, /value="new-session"/);
  assert.match(html, /belt-skill-1/);
});
