import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

const memoryRoot = resolve(tmpdir(), "first-use-vs-delivered-context-memory");
const sessionPath = (sessionId) =>
  join(
    memoryRoot,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );

function createMemoryFiles() {
  const files = new Map();
  const locks = new Map();
  return {
    files,
    api: {
      async mkdir() {},
      async read(path) {
        return files.get(path) ?? null;
      },
      async truncate(path, length) {
        const current = files.get(path);
        if (current === undefined) return;
        files.set(
          path,
          Buffer.from(current, "utf8").subarray(0, length).toString("utf8"),
        );
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((done) => {
          release = done;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
      async append(path, text) {
        files.set(path, (files.get(path) ?? "") + text);
      },
    },
  };
}

function openWithClock(files, sessionId) {
  let tick = 0;
  return openSessionEvents({
    root: memoryRoot,
    sessionId,
    files,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
  });
}

function assertNoTextInStoredEvents(raw, texts) {
  assert.equal(typeof raw, "string");
  for (const snippet of texts) {
    assert.equal(
      raw.includes(snippet),
      false,
      `stored event log must not include delivered text: ${snippet}`,
    );
  }
}

test("first use stays singular in session events while distinct skill parts, repeat, and replacement update estimated context", async () => {
  const { files, api } = createMemoryFiles();
  const sessionId = "session-skill-parts";
  const log = await openWithClock(api, sessionId);
  const skillRef = { kind: "skill", id: "release-notes" };

  const description = "Brief release notes skill summary";
  const partIntro = "Part one: collect merged change titles.";
  const partExamples = "Part two: group notes by audience and impact.";
  const partLimits = "Part three: flag open checks without guessing.";
  const replacement = "Short replacement body only.";
  const allTexts = [
    description,
    partIntro,
    partExamples,
    partLimits,
    replacement,
  ];

  const loadRecord = await log.record({
    type: "load",
    item: skillRef,
    cause: "user",
  });
  const firstUseRecord = await log.record({ type: "use", item: skillRef });
  const repeatAfterPartTwo = await log.record({ type: "use", item: skillRef });
  const repeatAfterSamePart = await log.record({ type: "use", item: skillRef });
  const repeatAfterPartThree = await log.record({
    type: "use",
    item: skillRef,
  });
  const repeatAfterReplace = await log.record({ type: "use", item: skillRef });

  assert.equal(loadRecord?.type, "load");
  assert.equal(loadRecord?.round, 1);
  assert.equal(firstUseRecord?.type, "use");
  assert.equal(firstUseRecord?.round, 1);
  assert.equal(repeatAfterPartTwo, null);
  assert.equal(repeatAfterSamePart, null);
  assert.equal(repeatAfterPartThree, null);
  assert.equal(repeatAfterReplace, null);
  assert.deepEqual(
    log.list().map((e) => ({ type: e.type, round: e.round, item: e.item })),
    [
      { type: "load", round: 1, item: skillRef },
      { type: "use", round: 1, item: skillRef },
    ],
  );

  const observations = [
    {
      kind: "skill",
      name: "release-notes",
      event: "loaded",
      text: description,
    },
    {
      kind: "skill",
      name: "release-notes",
      event: "instructions-read",
      part: "intro",
      text: partIntro,
    },
    {
      kind: "skill",
      name: "release-notes",
      event: "instructions-read",
      part: "examples",
      text: partExamples,
    },
    {
      kind: "skill",
      name: "release-notes",
      event: "instructions-read",
      part: "intro",
      text: partIntro,
    },
    {
      kind: "skill",
      name: "release-notes",
      event: "instructions-read",
      part: "limits",
      text: partLimits,
    },
    {
      kind: "skill",
      name: "release-notes",
      event: "instructions-read",
      textMode: "current",
      text: replacement,
    },
  ];

  const usage = contextUsage({ events: observations, trace: true });
  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items.length, 1);
  assert.deepEqual(usage.items[0], {
    kind: "skill",
    name: "release-notes",
    tokens: estimateItemSize(replacement),
    loaded: true,
    resident: false,
    inContext: true,
  });

  const trace = usage.eventTrace ?? [];
  assert.equal(trace.length, observations.length);
  assert.deepEqual(
    trace.map((entry) => entry.contentEffect),
    ["added", "added", "added", "repeated", "added", "replaced"],
  );
  assert.equal(trace[0].afterTokens, estimateItemSize(description));
  assert.equal(trace[1].afterTokens, estimateItemSize(description + partIntro));
  assert.equal(
    trace[2].afterTokens,
    estimateItemSize(description + partIntro + partExamples),
  );
  assert.equal(trace[3].tokenDelta, 0);
  assert.equal(trace[3].afterTokens, trace[2].afterTokens);
  assert.equal(
    trace[4].afterTokens,
    estimateItemSize(description + partIntro + partExamples + partLimits),
  );
  assert.equal(trace[5].afterTokens, estimateItemSize(replacement));
  assert.ok(trace[5].tokenDelta < 0);

  const rawStored = files.get(sessionPath(sessionId));
  assertNoTextInStoredEvents(rawStored, allTexts);
  assertNoTextInStoredEvents(JSON.stringify(trace), allTexts);
});

test("two servers with a namesake tool stay distinct when one definition is revealed before any call", async () => {
  const { files, api } = createMemoryFiles();
  const sessionId = "session-namesake-tools";
  const log = await openWithClock(api, sessionId);

  const alphaRef = { kind: "tool", id: "alpha-srv/lookup" };
  const betaRef = { kind: "tool", id: "beta-srv/lookup" };
  const alphaDefinition =
    "alpha-srv lookup schema: query string, optional limit integer.";

  await log.record({ type: "load", item: alphaRef, cause: "automatic" });
  await log.record({ type: "load", item: betaRef, cause: "automatic" });

  // Before any call, only alpha's definition is shown in contextUsage.
  const beforeCalls = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "alpha-srv",
        name: "lookup",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "beta-srv",
        name: "lookup",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "alpha-srv",
        name: "lookup",
        event: "definition-shown",
        text: alphaDefinition,
      },
    ],
  });

  assert.equal(beforeCalls.basis, "estimated");
  assert.deepEqual(beforeCalls.items, [
    {
      kind: "tool",
      serverId: "alpha-srv",
      name: "lookup",
      tokens: estimateItemSize(alphaDefinition),
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      kind: "tool",
      serverId: "beta-srv",
      name: "lookup",
      tokens: 0,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: false,
    },
  ]);

  // Event log has no use records yet even though alpha's definition was shown.
  assert.deepEqual(
    log.list().map((e) => e.type),
    ["load", "load"],
  );

  // Record first calls for each server's namesake tool; repeats return null.
  assert.equal(
    (await log.record({ type: "use", item: alphaRef }))?.type,
    "use",
  );
  assert.equal((await log.record({ type: "use", item: betaRef }))?.type, "use");
  assert.equal(await log.record({ type: "use", item: alphaRef }), null);
  assert.equal(await log.record({ type: "use", item: betaRef }), null);

  const afterCalls = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "alpha-srv",
        name: "lookup",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "beta-srv",
        name: "lookup",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "alpha-srv",
        name: "lookup",
        event: "definition-shown",
        text: alphaDefinition,
      },
      {
        kind: "tool",
        serverId: "alpha-srv",
        name: "lookup",
        event: "called",
        text: alphaDefinition,
      },
      {
        kind: "tool",
        serverId: "beta-srv",
        name: "lookup",
        event: "called",
      },
    ],
    trace: true,
  });

  assert.equal(afterCalls.basis, "estimated");
  assert.deepEqual(afterCalls.items, beforeCalls.items);
  assert.equal(afterCalls.eventTrace?.[3].contentEffect, "repeated");
  assert.equal(afterCalls.eventTrace?.[3].tokenDelta, 0);
  assert.equal(afterCalls.eventTrace?.[4].contentEffect, "none");
  assert.equal(afterCalls.eventTrace?.[4].afterTokens, 0);

  assertNoTextInStoredEvents(files.get(sessionPath(sessionId)), [
    alphaDefinition,
  ]);
});

test("used text stays retained after unload and round-end, while a fresh session resets both histories", async () => {
  const { files, api } = createMemoryFiles();
  const skillRef = { kind: "skill", id: "draft-check" };
  const firstText = "Initial draft check instructions text.";
  const secondPartText = "Second part read after reload in round two.";

  // Session A: load -> use -> unload -> round-end -> reload -> use again.
  const sessionA = await openWithClock(api, "session-a");
  assert.equal(
    (await sessionA.record({ type: "load", item: skillRef, cause: "user" }))
      ?.round,
    1,
  );
  assert.equal(
    (await sessionA.record({ type: "use", item: skillRef }))?.round,
    1,
  );
  assert.equal(
    (await sessionA.record({ type: "unload", item: skillRef }))?.round,
    1,
  );
  assert.equal((await sessionA.record({ type: "round-end" }))?.round, 1);
  assert.equal(
    (await sessionA.record({ type: "load", item: skillRef, cause: "user" }))
      ?.round,
    2,
  );
  // First-use state persists across unload, round-end, and reload in the same session.
  assert.equal(await sessionA.record({ type: "use", item: skillRef }), null);

  const afterUnload = contextUsage({
    events: [
      { kind: "skill", name: "draft-check", event: "loaded" },
      {
        kind: "skill",
        name: "draft-check",
        event: "instructions-read",
        part: "one",
        text: firstText,
      },
      { kind: "skill", name: "draft-check", event: "unloaded" },
    ],
  });
  assert.equal(afterUnload.basis, "estimated");
  assert.deepEqual(afterUnload.items, [
    {
      kind: "skill",
      name: "draft-check",
      tokens: estimateItemSize(firstText),
      loaded: false,
      resident: false,
      inContext: true,
    },
  ]);

  const afterReloadAndSecondPart = contextUsage({
    events: [
      { kind: "skill", name: "draft-check", event: "loaded" },
      {
        kind: "skill",
        name: "draft-check",
        event: "instructions-read",
        part: "one",
        text: firstText,
      },
      { kind: "skill", name: "draft-check", event: "unloaded" },
      { kind: "skill", name: "draft-check", event: "loaded" },
      {
        kind: "skill",
        name: "draft-check",
        event: "instructions-read",
        part: "two",
        text: secondPartText,
      },
    ],
  });
  assert.equal(afterReloadAndSecondPart.basis, "estimated");
  assert.deepEqual(afterReloadAndSecondPart.items, [
    {
      kind: "skill",
      name: "draft-check",
      tokens: estimateItemSize(firstText + secondPartText),
      loaded: true,
      resident: false,
      inContext: true,
    },
  ]);

  const reopenedA = await openWithClock(api, "session-a");
  assert.deepEqual(await reopenedA.refresh(), sessionA.list());
  assertNoTextInStoredEvents(files.get(sessionPath("session-a")), [
    firstText,
    secondPartText,
  ]);

  // Fresh Session B starts clean for both event history and estimated context.
  const sessionB = await openWithClock(api, "session-b");
  assert.deepEqual(sessionB.list(), []);
  assert.equal(
    (await sessionB.record({ type: "load", item: skillRef, cause: "user" }))
      ?.round,
    1,
  );
  assert.equal(
    (await sessionB.record({ type: "use", item: skillRef }))?.round,
    1,
  );

  assert.deepEqual(contextUsage({ events: [] }), {
    basis: "estimated",
    items: [],
  });
  assert.deepEqual(
    contextUsage({
      events: [{ kind: "skill", name: "draft-check", event: "loaded" }],
    }),
    {
      basis: "estimated",
      items: [
        {
          kind: "skill",
          name: "draft-check",
          tokens: 0,
          loaded: true,
          resident: false,
          inContext: true,
        },
      ],
    },
  );
  assertNoTextInStoredEvents(files.get(sessionPath("session-b")), [
    firstText,
    secondPartText,
  ]);
});

test("openSessionEvents rejects extra text fields and unloaded use with no side effects", async () => {
  const { files, api } = createMemoryFiles();
  const sessionId = "session-rejections";
  const log = await openWithClock(api, sessionId);
  const skillRef = { kind: "skill", id: "boundary-skill" };

  await assert.rejects(() => log.record({ type: "use", item: skillRef }));
  assert.equal(files.get(sessionPath(sessionId)), undefined);

  await log.record({ type: "load", item: skillRef, cause: "user" });
  const before = files.get(sessionPath(sessionId));

  for (const invalid of [
    { type: "use", item: skillRef, text: "must not be stored" },
    { type: "use", item: skillRef, part: "intro" },
    { type: "use", item: skillRef, textMode: "current" },
  ]) {
    await assert.rejects(() => log.record(invalid), TypeError);
    assert.equal(files.get(sessionPath(sessionId)), before);
  }
});
