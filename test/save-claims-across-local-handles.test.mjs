import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

const project = "shared-project";
const notes = { kind: "skill", id: "notes" };
const review = { kind: "skill", id: "review" };
const search = { kind: "tool", id: "search" };
const setA = [notes, search];
const setB = [review, search];
const unseen = [notes, review];

async function memoryPath(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "save-claims-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "memory.json");
}

function session(items) {
  return {
    project,
    beltItems: [],
    events: [
      ...items.map((item) => ({
        type: "load",
        item,
        cause: "user",
        round: 1,
        time: "2026-12-30T10:00:00.000Z",
      })),
      { type: "round-end", round: 1, time: "2026-12-30T10:01:00.000Z" },
      { type: "round-end", round: 2, time: "2026-12-30T10:02:00.000Z" },
    ],
  };
}

async function prepareClaim(t, path, items, reversed) {
  const file = nodeCacheFile(path);
  const replace = t.mock.method(file, "replace");
  const memory = openSaveMemory(file);
  const input = session(reversed ? items.toReversed() : items);
  const first = await memory.shouldAsk({
    ...input,
    events: input.events.slice(0, -1),
  });
  assert.deepEqual(first, { ask: false, reason: "too-early", items });
  const second = await memory.shouldAsk(input);
  assert.deepEqual(second, { ask: true, reason: "ask", items });

  // shouldAsk sorts the items, so reverse the duplicate at claim time too.
  const candidates = reversed ? second.items.toReversed() : second.items;
  return async () => {
    const result = await memory.claimAsk(project, candidates);
    assert.equal(replace.mock.callCount(), result.claimed ? 1 : 0);
    return result;
  };
}

async function raceClaims(t, path, { optOut = false } = {}) {
  // Finish every eligibility read before allowing any handle to claim.
  const claims = await Promise.all([
    prepareClaim(t, path, setA, false),
    prepareClaim(t, path, setA, true),
    prepareClaim(t, path, setB, false),
    prepareClaim(t, path, setB, true),
  ]);
  if (optOut) await openSaveMemory(nodeCacheFile(path)).optOut(project);
  return Promise.all(claims.map((claim) => claim()));
}

function assertOneWinner(pair) {
  assert.deepEqual(
    pair.filter((result) => result.claimed),
    [{ claimed: true }],
  );
  assert.deepEqual(
    pair.filter((result) => !result.claimed),
    [{ claimed: false, reason: "already-asked" }],
  );
}

test("independent local handles retain one claim per overlapping set in either order", async (t) => {
  const path = await memoryPath(t);
  const [a, reversedA, b, reversedB] = await raceClaims(t, path);
  assertOneWinner([a, reversedA]);
  assertOneWinner([b, reversedB]);

  const { projects } = JSON.parse(await readFile(path, "utf8"));
  const [entry] = Object.values(projects);
  assert.deepEqual(entry.asked.toSorted(), [setKey(setA), setKey(setB)].sort());

  const reopened = openSaveMemory(nodeCacheFile(path));
  for (const items of [setA, setB]) {
    assert.deepEqual(await reopened.shouldAsk(session(items.toReversed())), {
      ask: false,
      reason: "already-asked",
      items,
    });
  }
  assert.deepEqual(await reopened.shouldAsk(session(unseen)), {
    ask: true,
    reason: "ask",
    items: unseen,
  });
});

test("a separate handle can opt out after round two and before any claim", async (t) => {
  const path = await memoryPath(t);
  const results = await raceClaims(t, path, { optOut: true });
  for (const result of results) {
    assert.deepEqual(result, { claimed: false, reason: "opted-out" });
  }

  const { projects } = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(Object.values(projects), [{ optedOut: true, asked: [] }]);
  const reopened = openSaveMemory(nodeCacheFile(path));
  for (const items of [setA, setB, unseen]) {
    assert.deepEqual(await reopened.shouldAsk(session(items)), {
      ask: false,
      reason: "opted-out",
      items,
    });
  }
});
