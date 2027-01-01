import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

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

function roundEnd(round) {
  return {
    type: "round-end",
    time: "2026-12-30T10:00:02.000Z",
    round,
  };
}

function eligibleEvents(items, rounds = 2) {
  const events = items.map((item) => load(item.kind, item.id, "user", 1));
  for (let round = 1; round <= rounds; round++) {
    events.push(roundEnd(round));
  }
  return events;
}

function syntheticItems(index) {
  return [
    { kind: "skill", id: `skill-${index}` },
    { kind: "tool", id: `tool-${index}` },
  ];
}

function buildLongHistory(distinctCount) {
  const distinctKeys = [];
  const rawAsked = [];
  for (let index = 0; index < distinctCount; index++) {
    const key = setKey(syntheticItems(index));
    distinctKeys.push(key);
    rawAsked.push(key);
    if (index % 5 === 0) {
      // Repeat earlier entries in non-adjacent positions to exercise deduplication order.
      rawAsked.push(distinctKeys[0]);
      if (index > 0) rawAsked.push(distinctKeys[Math.floor(index / 2)]);
    }
  }
  // Repeat the last entry as well so trailing duplicates are covered.
  if (distinctKeys.length > 1) {
    rawAsked.push(distinctKeys[1]);
  }
  return { distinctKeys, rawAsked };
}

async function countArrayIncludesCalls(fn) {
  const original = Array.prototype.includes;
  let calls = 0;
  let elementChecks = 0;
  Array.prototype.includes = function (...args) {
    calls++;
    elementChecks += this.length;
    return original.apply(this, args);
  };
  try {
    const result = await fn();
    return { result, calls, elementChecks };
  } finally {
    Array.prototype.includes = original;
  }
}

test("parseMemory scales linearly without repeated linear duplicate scans", async () => {
  const project = "/projects/large-history";
  const optedOutProject = "/projects/opted-out";
  const pHash = sha256(project);
  const optOutHash = sha256(optedOutProject);

  const counts = [];
  for (const distinctCount of [500, 4000]) {
    const { rawAsked } = buildLongHistory(distinctCount);
    const initial = JSON.stringify({
      format: 1,
      projects: {
        [pHash]: { optedOut: false, asked: rawAsked },
        [optOutHash]: { optedOut: true, asked: [] },
      },
    });
    const file = memoryFile(initial);
    const memory = openSaveMemory(file);
    const unseenItems = syntheticItems(distinctCount + 99);

    const measured = await countArrayIncludesCalls(() =>
      memory.shouldAsk({
        project,
        events: eligibleEvents(unseenItems, 2),
        beltItems: [],
      }),
    );

    assert.equal(measured.result.ask, true);
    assert.equal(measured.result.reason, "ask");
    assert.equal(file.counts().writes, 0);
    counts.push({ distinctCount, calls: measured.calls });
  }

  // Only the single membership check in shouldAsk runs; parseMemory does no Array.includes loop.
  for (const entry of counts) {
    assert.ok(
      entry.calls <= 1,
      `expected at most 1 Array.includes call for ${entry.distinctCount} entries, got ${entry.calls}`,
    );
  }
  assert.equal(counts[0].calls, counts[1].calls);
});

test("reopened large history preserves order, suppression, opt-out, single claim, and persistence", async () => {
  const project = "/projects/large-history";
  const optedOutProject = "/projects/opted-out";
  const pHash = sha256(project);
  const optOutHash = sha256(optedOutProject);
  const distinctCount = 4000;
  const { distinctKeys, rawAsked } = buildLongHistory(distinctCount);

  assert.ok(rawAsked.length > distinctKeys.length);

  // Confirm set identity and hashing remain order-independent and unchanged.
  const firstItems = syntheticItems(0);
  const reversedItems = [firstItems[1], firstItems[0]];
  const expectedFirstKey = sha256(
    JSON.stringify([
      [firstItems[0].kind, firstItems[0].id],
      [firstItems[1].kind, firstItems[1].id],
    ]),
  );
  assert.equal(setKey(firstItems), expectedFirstKey);
  assert.equal(setKey(reversedItems), expectedFirstKey);
  assert.equal(distinctKeys[0], expectedFirstKey);

  const initial = JSON.stringify({
    format: 1,
    projects: {
      [pHash]: { optedOut: false, asked: rawAsked },
      [optOutHash]: { optedOut: true, asked: [] },
    },
  });
  const file = memoryFile(initial);
  const memory = openSaveMemory(file);

  const alreadyAskedItems = syntheticItems(Math.floor(distinctCount / 2));
  const unseenItems = [
    { kind: "skill", id: "skill-unseen" },
    { kind: "tool", id: "tool-unseen" },
  ];
  const unseenKey = setKey(unseenItems);
  assert.equal(distinctKeys.includes(unseenKey), false);

  // Previously asked set is suppressed after two completed rounds.
  const repeatedDecision = await memory.shouldAsk({
    project,
    events: eligibleEvents(alreadyAskedItems, 2),
    beltItems: [],
  });
  assert.equal(repeatedDecision.ask, false);
  assert.equal(repeatedDecision.reason, "already-asked");

  // Unseen set waits for two completed rounds, then asks.
  const tooEarly = await memory.shouldAsk({
    project,
    events: eligibleEvents(unseenItems, 1),
    beltItems: [],
  });
  assert.equal(tooEarly.ask, false);
  assert.equal(tooEarly.reason, "too-early");

  const askDecision = await memory.shouldAsk({
    project,
    events: eligibleEvents(unseenItems, 2),
    beltItems: [],
  });
  assert.equal(askDecision.ask, true);
  assert.equal(askDecision.reason, "ask");
  assert.deepEqual(askDecision.items, unseenItems);

  // Second opted-out project stays suppressed without writing.
  const optOutDecision = await memory.shouldAsk({
    project: optedOutProject,
    events: eligibleEvents(unseenItems, 2),
    beltItems: [],
  });
  assert.equal(optOutDecision.ask, false);
  assert.equal(optOutDecision.reason, "opted-out");
  const optOutClaim = await memory.claimAsk(optedOutProject, unseenItems);
  assert.deepEqual(optOutClaim, { claimed: false, reason: "opted-out" });
  assert.equal(file.counts().writes, 0);

  // Competing callers yield exactly one successful claim.
  const claimResults = await Promise.all([
    memory.claimAsk(project, unseenItems),
    memory.claimAsk(project, [unseenItems[1], unseenItems[0]]),
    memory.claimAsk(project, unseenItems),
  ]);
  const successes = claimResults.filter((r) => r.claimed);
  const alreadyAsked = claimResults.filter(
    (r) => !r.claimed && r.reason === "already-asked",
  );
  assert.equal(successes.length, 1);
  assert.equal(alreadyAsked.length, 2);
  assert.equal(file.counts().writes, 1);

  // Persisted format, privacy, deduplication, and first-occurrence order are preserved.
  const persistedText = file.snapshot();
  assert.equal(persistedText.includes(project), false);
  assert.equal(persistedText.includes(optedOutProject), false);
  const persisted = JSON.parse(persistedText);
  assert.deepEqual(Object.keys(persisted), ["format", "projects"]);
  assert.equal(persisted.format, 1);
  assert.deepEqual(Object.keys(persisted.projects[pHash]), [
    "optedOut",
    "asked",
  ]);
  assert.equal(persisted.projects[pHash].optedOut, false);
  assert.deepEqual(persisted.projects[pHash].asked, [
    ...distinctKeys,
    unseenKey,
  ]);
  assert.deepEqual(persisted.projects[optOutHash], {
    optedOut: true,
    asked: [],
  });

  // Reopen the persisted history and verify suppression continues.
  const reopened = openSaveMemory(file);
  const reopenedUnseen = await reopened.shouldAsk({
    project,
    events: eligibleEvents(unseenItems, 2),
    beltItems: [],
  });
  assert.equal(reopenedUnseen.ask, false);
  assert.equal(reopenedUnseen.reason, "already-asked");

  const reopenedOld = await reopened.shouldAsk({
    project,
    events: eligibleEvents(firstItems, 2),
    beltItems: [],
  });
  assert.equal(reopenedOld.ask, false);
  assert.equal(reopenedOld.reason, "already-asked");

  const reopenedOptOut = await reopened.shouldAsk({
    project: optedOutProject,
    events: eligibleEvents(unseenItems, 2),
    beltItems: [],
  });
  assert.equal(reopenedOptOut.ask, false);
  assert.equal(reopenedOptOut.reason, "opted-out");
});

test("invalid final record rejects the whole large memory file without writing", async () => {
  const project = "/projects/large-history";
  const pHash = sha256(project);
  const { rawAsked } = buildLongHistory(3000);
  rawAsked.push("not-a-valid-sha256");

  const damaged = JSON.stringify({
    format: 1,
    projects: {
      [pHash]: { optedOut: false, asked: rawAsked },
    },
  });
  const file = memoryFile(damaged);
  const memory = openSaveMemory(file);
  const unseenItems = syntheticItems(9999);

  const measured = await countArrayIncludesCalls(() =>
    memory.shouldAsk({
      project,
      events: eligibleEvents(unseenItems, 2),
      beltItems: [],
    }),
  );
  assert.equal(measured.result.ask, false);
  assert.equal(measured.result.reason, "memory-unreadable");
  assert.equal(measured.calls, 0);

  const claim = await memory.claimAsk(project, unseenItems);
  assert.deepEqual(claim, { claimed: false, reason: "memory-unreadable" });

  await assert.rejects(() => memory.markAsked(project, unseenItems));
  await assert.rejects(() => memory.optOut(project));

  assert.equal(file.snapshot(), damaged);
  assert.equal(file.counts().writes, 0);
});
