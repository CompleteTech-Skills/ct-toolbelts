import assert from "node:assert/strict";
import test from "node:test";
import { openSaveMemory } from "../packages/core/src/save-question-timing.ts";

const project = "save-spellings";
const sharedSkill = { kind: "skill", id: "shared/check,v1" };
const sharedTool = { kind: "tool", id: sharedSkill.id };

function memoryFile() {
  const writes = [];
  return {
    writes,
    async read() {
      return writes.at(-1);
    },
    async replace(text) {
      writes.push(text);
    },
  };
}

function roundTwo(items, ...changes) {
  const events = [
    ...items.map((item) => ({ type: "load", item, cause: "user", round: 1 })),
    { type: "round-end", round: 1 },
    ...changes.map((event) => ({ ...event, round: 2 })),
    { type: "round-end", round: 2 },
  ];
  return {
    project,
    beltItems: [],
    events: events.map((event, index) => ({
      ...event,
      time: new Date(index * 1000).toISOString(),
    })),
  };
}

async function assertAlreadyAsked(memory, items) {
  const replay = [...items].reverse();
  replay.push({ ...items[0] });
  assert.deepEqual(await memory.shouldAsk(roundTwo(replay)), {
    ask: false,
    reason: "already-asked",
    items,
  });
  assert.deepEqual(await memory.claimAsk(project, replay), {
    claimed: false,
    reason: "already-asked",
  });
}

for (const separator of [",", "/"]) {
  test(`save memory distinguishes sets whose IDs join to the same text with "${separator}"`, async () => {
    // Both sets are in kind/ID order so sorting cannot hide the collision.
    const first = [
      { kind: "skill", id: `audit:css${separator}build:js` },
      { kind: "skill", id: "lint:html" },
      sharedSkill,
      sharedTool,
    ];
    const second = [
      { kind: "skill", id: "audit:css" },
      { kind: "skill", id: `build:js${separator}lint:html` },
      sharedSkill,
      sharedTool,
    ];
    const joined = (items) => items.map(({ id }) => id).join(separator);
    assert.notDeepEqual(first, second);
    assert.equal(joined(first), joined(second));

    const file = memoryFile();
    const memory = openSaveMemory(file);
    const request = roundTwo(first);
    assert.deepEqual(
      await memory.shouldAsk({
        ...request,
        events: request.events.slice(0, -1),
      }),
      { ask: false, reason: "too-early", items: first },
    );
    const initial = await memory.shouldAsk(request);
    assert.deepEqual(initial, { ask: true, reason: "ask", items: first });
    assert.deepEqual(await memory.claimAsk(project, initial.items), {
      claimed: true,
    });

    const reopened = openSaveMemory(file);
    await assertAlreadyAsked(reopened, first);
    assert.equal(file.writes.length, 1);

    const next = await reopened.shouldAsk(roundTwo(second));
    assert.deepEqual(next, { ask: true, reason: "ask", items: second });
    assert.deepEqual(await reopened.claimAsk(project, next.items), {
      claimed: true,
    });

    const afterBoth = openSaveMemory(file);
    await assertAlreadyAsked(afterBoth, second);
    await assertAlreadyAsked(afterBoth, first);
    assert.equal(file.writes.length, 2);
  });
}

test("automatically reloading the tool leaves only the same-named skill eligible", async () => {
  const file = memoryFile();
  const memory = openSaveMemory(file);
  const pair = [sharedSkill, sharedTool];
  const automatic = roundTwo(
    pair,
    { type: "unload", item: sharedTool },
    { type: "load", item: sharedTool, cause: "automatic" },
  );
  assert.deepEqual(await memory.shouldAsk(automatic), {
    ask: false,
    reason: "too-few",
    items: [sharedSkill],
  });
  assert.deepEqual(await memory.shouldAsk(roundTwo(pair)), {
    ask: true,
    reason: "ask",
    items: pair,
  });
  assert.equal(file.writes.length, 0);
});

test("swapping a skill for a same-named tool qualifies until the project opts out", async () => {
  const file = memoryFile();
  const memory = openSaveMemory(file);
  const anchor = { kind: "skill", id: "audit:css" };
  assert.deepEqual(await memory.claimAsk(project, [anchor, sharedSkill]), {
    claimed: true,
  });
  const items = [anchor, sharedTool];
  const request = roundTwo(items);
  assert.deepEqual(await memory.shouldAsk(request), {
    ask: true,
    reason: "ask",
    items,
  });

  await memory.optOut(project);
  const reopened = openSaveMemory(file);
  assert.deepEqual(await reopened.shouldAsk(request), {
    ask: false,
    reason: "opted-out",
    items,
  });
  assert.deepEqual(await reopened.claimAsk(project, items), {
    claimed: false,
    reason: "opted-out",
  });
  assert.deepEqual(await reopened.shouldAsk({ ...request, project: "other" }), {
    ask: true,
    reason: "ask",
    items,
  });
  assert.equal(file.writes.length, 2);
});
