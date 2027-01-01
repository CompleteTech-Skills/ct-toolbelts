import assert from "node:assert/strict";
import test from "node:test";
import { planUnload } from "../packages/server/src/unload-plan.ts";
import { unloadSharedOwnerPreview } from "../packages/picker/src/unload-shared-owner-preview.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});
const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });

test("shows shared largest item, separate server copy, equal size rows, and retained text", () => {
  const shared = skill("largest");
  const alphaCopy = tool("alpha", "lookup");
  const betaCopy = tool("beta", "lookup");
  const siblingA = skill("sibling-a");
  const siblingB = skill("sibling-b");
  const state = {
    loads: {
      beltA: [shared, alphaCopy, betaCopy, siblingA, siblingB],
      beltB: [shared],
    },
    inContext: {
      "skill:largest": { kind: "skill", name: "largest", tokens: 900 },
      "tool:alpha/lookup": {
        kind: "tool",
        name: "alpha/lookup",
        tokens: 700,
      },
      "tool:beta/lookup": {
        kind: "tool",
        name: "beta/lookup",
        tokens: 700,
      },
      "skill:sibling-a": { kind: "skill", name: "sibling-a", tokens: 100 },
      "skill:sibling-b": { kind: "skill", name: "sibling-b", tokens: 100 },
    },
  };
  const rows = [
    row("skill:largest", "skill", "largest", 900),
    row("tool:alpha/lookup", "tool", "alpha/lookup", 700),
    row("tool:beta/lookup", "tool", "beta/lookup", 700),
    row("skill:sibling-b", "skill", "sibling-b", 100),
    row("skill:sibling-a", "skill", "sibling-a", 100),
  ];
  const originalState = structuredClone(state);
  const plan = planUnload(state, "beltA");
  const originalPlan = structuredClone(plan);
  const preview = unloadSharedOwnerPreview(state, plan, rows);

  assert.deepEqual(state, originalState);
  assert.deepEqual(plan, originalPlan);
  assert.deepEqual(preview.remainsShared, [
    { ...rows[0], remainingOwners: ["beltB"] },
  ]);
  assert.deepEqual(
    preview.losesFinalOwner.map((item) => item.id),
    [
      "tool:alpha/lookup",
      "tool:beta/lookup",
      "skill:sibling-a",
      "skill:sibling-b",
    ],
  );
  assert.deepEqual(
    preview.retainedText.map((item) => [item.id, item.retainedTokens]),
    [
      ["tool:alpha/lookup", 700],
      ["tool:beta/lookup", 700],
      ["skill:sibling-a", 100],
      ["skill:sibling-b", 100],
    ],
  );
  assert.match(preview.note, /cannot promise.*space will be freed/i);
  assert.doesNotMatch(preview.note, /will free|frees space/i);
});

test("a second preview uses the updated membership after the last owner disappears", () => {
  const shared = skill("largest");
  const original = {
    loads: { beltA: [shared], beltB: [shared] },
    inContext: {
      "skill:largest": { kind: "skill", name: "largest", tokens: 900 },
    },
  };
  const sizes = [row("skill:largest", "skill", "largest", 900)];
  const first = planUnload(original, "beltA");
  assert.deepEqual(
    unloadSharedOwnerPreview(original, first, sizes).remainsShared.map(
      (item) => item.remainingOwners,
    ),
    [["beltB"]],
  );

  const afterFirst = { ...original, loads: first.loads };
  const second = planUnload(afterFirst, "beltB");
  const preview = unloadSharedOwnerPreview(afterFirst, second, sizes);
  assert.deepEqual(preview.remainsShared, []);
  assert.deepEqual(
    preview.losesFinalOwner.map((item) => item.id),
    ["skill:largest"],
  );
  assert.deepEqual(
    preview.retainedText.map((item) => item.id),
    ["skill:largest"],
  );
});
