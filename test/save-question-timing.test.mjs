import test from "node:test";
import assert from "node:assert/strict";
import {
  addedItems,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function memoryFile(initial) {
  let content = initial;
  let reads = 0;
  let writes = 0;
  return {
    async read() {
      reads++;
      return content;
    },
    async replace(text) {
      writes++;
      content = text;
    },
    snapshot() {
      return content;
    },
    counts() {
      return { reads, writes };
    },
  };
}

function load(kind, id, cause = "user", round = 1) {
  return {
    type: "load",
    item: { kind, id },
    cause,
    time: "2026-12-30T10:00:00.000Z",
    round,
  };
}

function unload(kind, id, round = 1) {
  return {
    type: "unload",
    item: { kind, id },
    time: "2026-12-30T10:00:01.000Z",
    round,
  };
}

function roundEnd(round) {
  return {
    type: "round-end",
    time: "2026-12-30T10:00:02.000Z",
    round,
  };
}

test("asks after round two", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const baseEvents = [
    load("tool", "linter", "user", 1),
    load("skill", "review", "user", 1),
    roundEnd(1),
  ];

  const afterOne = await memory.shouldAsk({
    project: "/projects/alpha",
    events: baseEvents,
    beltItems: [],
  });
  assert.equal(afterOne.ask, false);
  assert.equal(afterOne.reason, "too-early");
  assert.deepEqual(afterOne.items, [
    { kind: "skill", id: "review" },
    { kind: "tool", id: "linter" },
  ]);

  const afterTwo = await memory.shouldAsk({
    project: "/projects/alpha",
    events: [...baseEvents, roundEnd(2)],
    beltItems: [],
  });
  assert.equal(afterTwo.ask, true);
  assert.equal(afterTwo.reason, "ask");
  assert.deepEqual(afterTwo.items, [
    { kind: "skill", id: "review" },
    { kind: "tool", id: "linter" },
  ]);
  assert.equal(file.counts().writes, 0);
});

test("never for one item", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = [
    load("skill", "only-one", "user", 1),
    load("skill", "only-one", "user", 1),
    roundEnd(1),
    roundEnd(2),
  ];

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events,
    beltItems: [],
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "too-few");
  assert.deepEqual(decision.items, [{ kind: "skill", id: "only-one" }]);
  assert.equal(file.counts().writes, 0);
});

test("pinned and belt items do not count", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = [
    load("skill", "auto-skill", "automatic", 1),
    load("belt", "starter-belt", "user", 1),
    load("tool", "from-belt", "user", 1),
    load("skill", "manual-one", "user", 1),
    roundEnd(1),
    roundEnd(2),
  ];
  const beltItems = [{ kind: "tool", id: "from-belt" }];

  assert.deepEqual(addedItems(events, beltItems), [
    { kind: "skill", id: "manual-one" },
  ]);

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events,
    beltItems,
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "too-few");
});

test("unloaded item leaves the set", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const events = [
    load("skill", "a", "user", 1),
    load("tool", "b", "user", 1),
    unload("tool", "b", 1),
    roundEnd(1),
    roundEnd(2),
  ];

  assert.deepEqual(addedItems(events, []), [{ kind: "skill", id: "a" }]);

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events,
    beltItems: [],
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "too-few");
});

test("same set in another order asked once", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  const firstOrder = [
    { kind: "tool", id: "b" },
    { kind: "skill", id: "a" },
  ];
  const secondOrder = [
    { kind: "skill", id: "a" },
    { kind: "tool", id: "b" },
  ];

  assert.equal(setKey(firstOrder), setKey(secondOrder));
  await memory.markAsked("/projects/alpha", firstOrder);

  const stored = file.snapshot();
  assert.equal(typeof stored, "string");
  assert.equal(stored.includes("/projects/alpha"), false);

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "already-asked");
});

test("changed set asks again", async () => {
  const file = memoryFile(undefined);
  const memory = openSaveMemory(file);
  await memory.markAsked("/projects/alpha", [
    { kind: "skill", id: "a" },
    { kind: "tool", id: "b" },
  ]);

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      load("tool", "c", "user", 2),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  });
  assert.equal(decision.ask, true);
  assert.equal(decision.reason, "ask");
});

test("opt-out is per project and survives reopening", async () => {
  const file = memoryFile(undefined);
  const first = openSaveMemory(file);
  await first.optOut("/projects/alpha");

  const stored = file.snapshot();
  assert.equal(typeof stored, "string");
  assert.equal(stored.includes("/projects/alpha"), false);

  const reopened = openSaveMemory(file);
  const optedOutEarly = await reopened.shouldAsk({
    project: "/projects/alpha",
    events: [load("skill", "only", "user", 1)],
    beltItems: [],
  });
  assert.equal(optedOutEarly.ask, false);
  assert.equal(optedOutEarly.reason, "opted-out");

  const otherProject = await reopened.shouldAsk({
    project: "/projects/beta",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  });
  assert.equal(otherProject.ask, true);
  assert.equal(otherProject.reason, "ask");
});

test("damaged file stays unchanged", async () => {
  const damaged = "{not valid json";
  const file = memoryFile(damaged);
  const memory = openSaveMemory(file);

  const decision = await memory.shouldAsk({
    project: "/projects/alpha",
    events: [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
      roundEnd(2),
    ],
    beltItems: [],
  });
  assert.equal(decision.ask, false);
  assert.equal(decision.reason, "memory-unreadable");

  await assert.rejects(() =>
    memory.markAsked("/projects/alpha", [
      { kind: "skill", id: "a" },
      { kind: "tool", id: "b" },
    ]),
  );
  await assert.rejects(() => memory.optOut("/projects/alpha"));

  assert.equal(file.snapshot(), damaged);
  assert.equal(file.counts().writes, 0);
});

test("parallel markAsked and optOut keep both", async () => {
  let content;
  const delay = () => new Promise((resolve) => setTimeout(resolve, 10));
  const file = {
    async read() {
      await delay();
      return content;
    },
    async replace(text) {
      await delay();
      content = text;
    },
  };
  const memory = openSaveMemory(file);
  const items = [
    { kind: "skill", id: "a" },
    { kind: "tool", id: "b" },
  ];

  await Promise.all([
    memory.markAsked("/projects/alpha", items),
    memory.optOut("/projects/alpha"),
  ]);

  const parsed = JSON.parse(content);
  const entries = Object.values(parsed.projects);
  assert.equal(parsed.format, 1);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].optedOut, true);
  assert.deepEqual(entries[0].asked, [setKey(items)]);
});

test("validates afterRounds and handles read errors", async (t) => {
  await t.test("afterRounds must be a positive integer", async () => {
    const memory = openSaveMemory(memoryFile(undefined));
    const events = [
      load("skill", "a", "user", 1),
      load("tool", "b", "user", 1),
      roundEnd(1),
    ];

    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () =>
          memory.shouldAsk({
            project: "/projects/alpha",
            events,
            beltItems: [],
            afterRounds: invalid,
          }),
        RangeError,
      );
    }

    const custom = await memory.shouldAsk({
      project: "/projects/alpha",
      events,
      beltItems: [],
      afterRounds: 1,
    });
    assert.equal(custom.ask, true);
    assert.equal(custom.reason, "ask");
  });

  await t.test("read errors fail closed without overwriting", async () => {
    let writes = 0;
    const file = {
      async read() {
        throw new Error("disk error");
      },
      async replace() {
        writes++;
      },
    };
    const memory = openSaveMemory(file);

    const decision = await memory.shouldAsk({
      project: "/projects/alpha",
      events: [
        load("skill", "a", "user", 1),
        load("tool", "b", "user", 1),
        roundEnd(1),
        roundEnd(2),
      ],
      beltItems: [],
    });
    assert.equal(decision.ask, false);
    assert.equal(decision.reason, "memory-unreadable");
    await assert.rejects(() =>
      memory.markAsked("/projects/alpha", [
        { kind: "skill", id: "a" },
        { kind: "tool", id: "b" },
      ]),
    );
    await assert.rejects(() => memory.optOut("/projects/alpha"));
    assert.equal(writes, 0);
  });
});
