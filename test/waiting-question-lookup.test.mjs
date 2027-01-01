import test from "node:test";
import assert from "node:assert/strict";
import {
  agentWaitingMessage,
  createWaitingRequests,
} from "../packages/core/src/waiting-requests.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  let calls = 0;
  let fault = null;
  return {
    now() {
      calls += 1;
      if (fault !== null) {
        const next = fault;
        fault = null;
        if (next instanceof Error) throw next;
        return next;
      }
      return new Date(time);
    },
    advanceMs(ms) {
      time += ms;
    },
    failNextWith(errorOrValue) {
      fault = errorOrValue;
    },
    get calls() {
      return calls;
    },
  };
}

function makeIds(prefix = "req") {
  let count = 0;
  let calls = 0;
  let fault = null;
  return {
    next() {
      calls += 1;
      if (fault !== null) {
        const next = fault;
        fault = null;
        if (next.kind === "throw") throw next.value;
        return next.value;
      }
      return `${prefix}-${++count}`;
    },
    failNextThrow(error) {
      fault = { kind: "throw", value: error };
    },
    failNextValue(value) {
      fault = { kind: "value", value };
    },
    get calls() {
      return calls;
    },
  };
}

/** Simple linear-scan reference matching the original waiting queue contract. */
function createReferenceQueue({ now, newId, saved }) {
  const entries = [];
  const usedIds = new Set();
  const takenIds = new Set();

  if (saved !== undefined) {
    for (const entry of saved.requests) {
      entries.push({ ...entry });
      usedIds.add(entry.id);
    }
  }

  return {
    add(input) {
      const existing = entries.find(
        (entry) =>
          entry.status === "waiting" &&
          entry.kind === input.kind &&
          entry.itemId === input.itemId &&
          entry.version === input.version &&
          entry.operation === input.operation,
      );
      if (existing) {
        return { ...existing };
      }
      const id = newId();
      if (typeof id !== "string" || id.trim().length === 0) {
        throw new TypeError("newId() must return a non-blank string");
      }
      if (usedIds.has(id)) {
        throw new TypeError(`Duplicate waiting request id: ${id}`);
      }
      const date = now();
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
        throw new TypeError("now() must return a valid Date");
      }
      const record = {
        kind: input.kind,
        itemId: input.itemId,
        itemName: input.itemName,
        version: input.version,
        operation: input.operation,
        reason: input.reason,
        id,
        askedAt: date.toISOString(),
        status: "waiting",
        answeredAt: null,
      };
      usedIds.add(id);
      entries.push(record);
      return { ...record };
    },
    list() {
      return entries.map((entry) => ({ ...entry }));
    },
    answer(id, answer, by) {
      const entry = entries.find((item) => item.id === id);
      if (!entry) return { status: "not-found" };
      if (entry.status !== "waiting") return { status: "refused" };
      if (by !== "person" || (answer !== "yes" && answer !== "no")) {
        return { status: "refused" };
      }
      const date = now();
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
        throw new TypeError("now() must return a valid Date");
      }
      entry.answeredAt = date.toISOString();
      entry.status = answer === "yes" ? "approved" : "refused";
      return { status: "answered" };
    },
    take(id, key) {
      const entry = entries.find((item) => item.id === id);
      if (!entry || entry.status !== "approved" || takenIds.has(id)) {
        return false;
      }
      if (
        entry.kind !== key.kind ||
        entry.itemId !== key.itemId ||
        entry.version !== key.version ||
        entry.operation !== key.operation
      ) {
        return false;
      }
      takenIds.add(id);
      return true;
    },
    snapshot() {
      return {
        format: 1,
        requests: entries
          .filter((entry) => entry.status === "waiting")
          .map((entry) => ({ ...entry })),
      };
    },
  };
}

test("scripted queue matches linear reference across adds, retries, refusals, and snapshot reopen", () => {
  const actualClock = makeClock();
  const refClock = makeClock();
  const actualIds = makeIds("q");
  const refIds = makeIds("q");

  let actual = createWaitingRequests({
    now: actualClock.now,
    newId: actualIds.next,
  });
  let ref = createReferenceQueue({
    now: refClock.now,
    newId: refIds.next,
  });

  const base = {
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Initial request",
  };
  const altOp = { ...base, operation: "download", reason: "Download first" };
  const altVer = { ...base, version: "1.0.1", reason: "Updated version" };
  const altKind = { ...base, kind: "flagged", reason: "Flagged item" };
  const sepA = {
    kind: "approval",
    itemId: "a:b",
    itemName: "Sep A",
    version: "1",
    operation: "load",
    reason: "Separator A",
  };
  const sepB = {
    kind: "approval",
    itemId: "a",
    itemName: "Sep B",
    version: "b:1",
    operation: "load",
    reason: "Separator B",
  };
  const sepC = {
    kind: "approval",
    itemId: 'a","b|c[0]\n',
    itemName: "Sep C",
    version: '1"2\t3\\4',
    operation: "download",
    reason: "JSON-like separators",
  };

  function assertSynced() {
    assert.deepEqual(actual.list(), ref.list());
    assert.deepEqual(actual.snapshot(), ref.snapshot());
    assert.equal(actualIds.calls, refIds.calls);
    assert.equal(actualClock.calls, refClock.calls);
  }

  function stepAdd(input) {
    const a = actual.add(input);
    const r = ref.add(input);
    assert.deepEqual(a, r);
    assert.equal(agentWaitingMessage(a), agentWaitingMessage(r));
    assertSynced();
    return a;
  }

  function stepAnswer(id, answer, by) {
    assert.deepEqual(actual.answer(id, answer, by), ref.answer(id, answer, by));
    assertSynced();
  }

  function stepAdvance(ms) {
    actualClock.advanceMs(ms);
    refClock.advanceMs(ms);
  }

  // Initial additions with distinct operations, versions, kinds, and separator IDs
  const rBase = stepAdd(base);
  stepAdvance(1000);
  const rAltOp = stepAdd(altOp);
  stepAdvance(1000);
  const rAltVer = stepAdd(altVer);
  stepAdvance(1000);
  const rAltKind = stepAdd(altKind);
  stepAdvance(1000);
  const rSepA = stepAdd(sepA);
  stepAdvance(1000);
  const rSepB = stepAdd(sepB);
  stepAdvance(1000);
  const rSepC = stepAdd(sepC);

  assert.equal(
    new Set([
      rBase.id,
      rAltOp.id,
      rAltVer.id,
      rAltKind.id,
      rSepA.id,
      rSepB.id,
      rSepC.id,
    ]).size,
    7,
  );

  // Duplicate retries preserve first request, timestamp, and message without touching clock or id generator
  stepAdvance(5000);
  const beforeDupIdCalls = actualIds.calls;
  const beforeDupClockCalls = actualClock.calls;
  const dupBase = stepAdd({
    ...base,
    itemName: "Alpha Renamed",
    reason: "Retry reason",
  });
  assert.equal(dupBase.id, rBase.id);
  assert.equal(dupBase.itemName, "Alpha Skill");
  assert.equal(dupBase.reason, "Initial request");
  assert.equal(dupBase.askedAt, rBase.askedAt);
  assert.equal(actualIds.calls, beforeDupIdCalls);
  assert.equal(actualClock.calls, beforeDupClockCalls);

  // Nonhuman and invalid answers leave lookup consistent
  stepAnswer(rBase.id, "yes", "agent");
  stepAnswer(rBase.id, "no", "agent");
  stepAnswer(rBase.id, "approved", "person");
  stepAnswer("missing-id", "yes", "person");
  const dupAfterNonhuman = stepAdd({ ...base, reason: "Still waiting" });
  assert.equal(dupAfterNonhuman.id, rBase.id);

  // Refuse rBase, approve rAltOp, verify tuples are released only on completed answer
  stepAdvance(2000);
  stepAnswer(rBase.id, "no", "person");
  stepAnswer(rBase.id, "yes", "person");
  stepAdvance(2000);
  stepAnswer(rAltOp.id, "yes", "person");
  assert.equal(actual.take(rAltOp.id, altOp), ref.take(rAltOp.id, altOp));
  assert.equal(actual.take(rAltOp.id, altOp), ref.take(rAltOp.id, altOp));

  // Re-adding refused and approved tuples gets fresh IDs and preserves earlier list ordering
  stepAdvance(3000);
  const rBase2 = stepAdd({ ...base, reason: "Asked again after refusal" });
  assert.notEqual(rBase2.id, rBase.id);
  const rAltOp2 = stepAdd({ ...altOp, reason: "Asked again after approval" });
  assert.notEqual(rAltOp2.id, rAltOp.id);

  // Reopen from JSON snapshot: waiting tuples remain indexed and duplicate retries still hit
  const saved = JSON.parse(JSON.stringify(actual.snapshot()));
  const refSaved = JSON.parse(JSON.stringify(ref.snapshot()));
  assert.deepEqual(saved, refSaved);

  actual = createWaitingRequests({
    now: actualClock.now,
    newId: actualIds.next,
    saved,
  });
  ref = createReferenceQueue({
    now: refClock.now,
    newId: refIds.next,
    saved: refSaved,
  });
  assertSynced();

  stepAdvance(4000);
  const reopenedDup = stepAdd({ ...sepC, itemName: "Other name" });
  assert.equal(reopenedDup.id, rSepC.id);
  assert.equal(reopenedDup.askedAt, rSepC.askedAt);

  // Completing a restored request releases its tuple for a new ID
  stepAnswer(rSepC.id, "no", "person");
  stepAdvance(1000);
  const sepC2 = stepAdd(sepC);
  assert.notEqual(sepC2.id, rSepC.id);
});

test("failed id generation, bad clock, and nonhuman responses leave lookup consistent", () => {
  const clock = makeClock();
  const ids = makeIds("err");
  const queue = createWaitingRequests({ now: clock.now, newId: ids.next });

  const firstInput = {
    kind: "approval",
    itemId: "skill:one",
    itemName: "One",
    version: "1.0.0",
    operation: "load",
    reason: "Need one",
  };
  const secondInput = {
    kind: "approval",
    itemId: "skill:two",
    itemName: "Two",
    version: "1.0.0",
    operation: "download",
    reason: "Need two",
  };

  const first = queue.add(firstInput);

  // 1. Throwing newId()
  ids.failNextThrow(new Error("id source down"));
  assert.throws(() => queue.add(secondInput), /id source down/);
  assert.equal(queue.list().length, 1);

  // 2. Blank newId()
  ids.failNextValue("   ");
  assert.throws(() => queue.add(secondInput), TypeError);
  assert.equal(queue.list().length, 1);

  // 3. Reused newId()
  ids.failNextValue(first.id);
  assert.throws(() => queue.add(secondInput), /Duplicate waiting request id/);
  assert.equal(queue.list().length, 1);

  // 4. Throwing / invalid Date clock on add()
  clock.failNextWith(new Error("clock unavailable"));
  assert.throws(() => queue.add(secondInput), /clock unavailable/);
  assert.equal(queue.list().length, 1);

  clock.failNextWith(new Date("invalid"));
  assert.throws(() => queue.add(secondInput), TypeError);
  assert.equal(queue.list().length, 1);

  // After all add failures, secondInput can still be added cleanly and first is still deduped
  const second = queue.add(secondInput);
  assert.notEqual(second.id, first.id);
  assert.equal(queue.add(secondInput).id, second.id);
  assert.equal(queue.add(firstInput).id, first.id);

  // 5. Nonhuman answer leaves tuple indexed
  assert.deepEqual(queue.answer(second.id, "yes", "agent"), {
    status: "refused",
  });
  assert.equal(queue.add(secondInput).id, second.id);

  // 6. Bad clock on answer() leaves request waiting and tuple indexed
  clock.failNextWith(new Date(Number.NaN));
  assert.throws(() => queue.answer(second.id, "no", "person"), TypeError);
  const stillWaiting = queue.list().find((item) => item.id === second.id);
  assert.equal(stillWaiting.status, "waiting");
  assert.equal(stillWaiting.answeredAt, null);
  assert.equal(queue.add(secondInput).id, second.id);

  // 7. Real answer completes and releases tuple
  assert.deepEqual(queue.answer(second.id, "no", "person"), {
    status: "answered",
  });
  const afterRefusal = queue.add(secondInput);
  assert.notEqual(afterRefusal.id, second.id);
  assert.equal(queue.list().length, 3);
});

test("long queue with many prior refusals deduplicates tail duplicates without calling newId or now", () => {
  const clock = makeClock();
  const ids = makeIds("long");
  const queue = createWaitingRequests({ now: clock.now, newId: ids.next });

  const priorCount = 2500;
  for (let i = 0; i < priorCount; i += 1) {
    const req = queue.add({
      kind: i % 3 === 0 ? "approval" : i % 3 === 1 ? "score" : "flagged",
      itemId: `skill:item-${i}`,
      itemName: `Item ${i}`,
      version: "1.0.0",
      operation: i % 2 === 0 ? "load" : "download",
      reason: `Request ${i}`,
    });
    assert.deepEqual(queue.answer(req.id, "no", "person"), {
      status: "answered",
    });
    clock.advanceMs(1000);
  }

  const tailInput = {
    kind: "approval",
    itemId: "skill:tail|with:separators",
    itemName: "Tail Skill",
    version: "2.3.4",
    operation: "load",
    reason: "Waiting at the end",
  };
  const tail = queue.add(tailInput);
  const expectedMessage = agentWaitingMessage(tail);

  clock.advanceMs(60_000);
  const idCallsBefore = ids.calls;
  const clockCallsBefore = clock.calls;

  for (let i = 0; i < 1000; i += 1) {
    const repeat = queue.add({
      ...tailInput,
      itemName: `Changed ${i}`,
      reason: `Retry ${i}`,
    });
    assert.equal(repeat.id, tail.id);
    assert.equal(repeat.askedAt, tail.askedAt);
    assert.equal(repeat.itemName, "Tail Skill");
    assert.equal(repeat.reason, "Waiting at the end");
    assert.equal(agentWaitingMessage(repeat), expectedMessage);
  }

  assert.equal(ids.calls, idCallsBefore);
  assert.equal(clock.calls, clockCallsBefore);
  assert.equal(queue.list().length, priorCount + 1);
  assert.equal(queue.list()[priorCount].id, tail.id);
  assert.equal(queue.snapshot().requests.length, 1);
  assert.equal(queue.snapshot().requests[0].id, tail.id);

  // Completing the tail request releases its tuple for a fresh ID while keeping order
  assert.deepEqual(queue.answer(tail.id, "no", "person"), {
    status: "answered",
  });
  const tailRetry = queue.add(tailInput);
  assert.notEqual(tailRetry.id, tail.id);
  assert.equal(queue.list().length, priorCount + 2);
  assert.equal(queue.list()[priorCount].id, tail.id);
  assert.equal(queue.list()[priorCount + 1].id, tailRetry.id);
});
