import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeDeferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeControlledLockedFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let beforeLock = null;
  let beforeRead = null;

  const file = {
    async read() {
      if (beforeRead) {
        const hook = beforeRead;
        beforeRead = null;
        await hook();
      }
      reads += 1;
      return stored;
    },
    async replace(text) {
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      locks += 1;
      if (beforeLock) {
        const hook = beforeLock;
        beforeLock = null;
        await hook();
      }
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      activeLocks += 1;
      maxActiveLocks = Math.max(maxActiveLocks, activeLocks);
      try {
        return await action();
      } finally {
        activeLocks -= 1;
        release();
      }
    },
  };

  return {
    file,
    get text() {
      return stored;
    },
    get state() {
      return readStarState(stored);
    },
    get counts() {
      return { reads, replaces, locks, maxActiveLocks };
    },
    onNextLock(hook) {
      beforeLock = hook;
    },
    onNextRead(hook) {
      beforeRead = hook;
    },
  };
}

const userLoad = (kind = "belt", id = "sample-belt") => ({
  type: "load",
  item: { kind, id },
  cause: "user",
  time: "2026-12-30T10:00:00.000Z",
  round: 1,
});

const autoLoad = (kind = "belt", id = "sample-belt") => ({
  type: "load",
  item: { kind, id },
  cause: "automatic",
  time: "2026-12-30T10:00:01.000Z",
  round: 1,
});

test("delayed lock: clearing, replacing, or mutating nested cause on a user load still counts use 5", async () => {
  const cases = [
    {
      name: "cleared",
      mutate(buffer) {
        buffer.length = 0;
      },
    },
    {
      name: "replaced with automatic reload",
      mutate(buffer) {
        buffer.splice(0, buffer.length, autoLoad("belt", "replacement"));
      },
    },
    {
      name: "nested cause changed to automatic",
      mutate(buffer) {
        buffer[0].cause = "automatic";
      },
    },
    {
      name: "nested type changed to unload",
      mutate(buffer) {
        buffer[0].type = "unload";
      },
    },
  ];

  for (const scenario of cases) {
    await test(scenario.name, async () => {
      const store = makeControlledLockedFile({ ...newStarState, uses: 4 });
      const openerA = openStarCommandState(store.file);
      const openerB = openStarCommandState(store.file);

      const lockEntered = makeDeferred();
      const releaseLock = makeDeferred();
      store.onNextLock(async () => {
        lockEntered.resolve();
        await releaseLock.promise;
      });

      const buffer = [userLoad("belt", "secret-belt-name")];
      const pending = openerA.completeCommand(buffer);
      await lockEntered.promise;
      scenario.mutate(buffer);
      releaseLock.resolve();

      const result = await pending;
      assert.equal(result.counted, true);
      assert.equal(result.state.uses, 5);
      assert.equal(result.message, "ask-tool-belts");
      assert.equal(store.counts.replaces, 1);

      const persisted = await openerB.read();
      assert.deepEqual(persisted, {
        ...newStarState,
        uses: 5,
      });
      assert.equal(store.text.includes("secret-belt-name"), false);
      assert.equal(store.text.includes("replacement"), false);
    });
  }
});

test("delayed read: extending, replacing, or mutating nested cause on an automatic reload does not count near use 5 or 10", async () => {
  const cases = [
    {
      name: "extended with user load near use 5",
      initialUses: 4,
      mutate(buffer) {
        buffer.push(userLoad("belt", "later-user-load"));
      },
    },
    {
      name: "replaced with user load near use 5",
      initialUses: 4,
      mutate(buffer) {
        buffer.splice(0, buffer.length, userLoad("skill", "replaced-load"));
      },
    },
    {
      name: "nested cause changed to user near use 10",
      initialUses: 9,
      mutate(buffer) {
        buffer[0].cause = "user";
      },
    },
    {
      name: "extended with user load near use 10",
      initialUses: 9,
      mutate(buffer) {
        buffer.push(userLoad("tool", "later-tool-load"));
      },
    },
  ];

  for (const scenario of cases) {
    await test(scenario.name, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: scenario.initialUses,
      });
      const openerA = openStarCommandState(store.file);
      const openerB = openStarCommandState(store.file);

      const readEntered = makeDeferred();
      const releaseRead = makeDeferred();
      store.onNextRead(async () => {
        readEntered.resolve();
        await releaseRead.promise;
      });

      const buffer = [autoLoad("belt", "auto-belt")];
      const pending = openerA.completeCommand(buffer);
      await readEntered.promise;
      scenario.mutate(buffer);
      releaseRead.resolve();

      const result = await pending;
      assert.equal(result.counted, false);
      assert.equal(result.state.uses, scenario.initialUses);
      assert.equal(result.message, null);
      assert.equal(store.counts.replaces, 0);

      const persisted = await openerB.read();
      assert.deepEqual(persisted, {
        ...newStarState,
        uses: scenario.initialUses,
      });
    });
  }
});

test("delayed read: mutating a user load buffer does not lose the count near use 10", async () => {
  const store = makeControlledLockedFile({ ...newStarState, uses: 9 });
  const openerA = openStarCommandState(store.file);
  const openerB = openStarCommandState(store.file);

  const readEntered = makeDeferred();
  const releaseRead = makeDeferred();
  store.onNextRead(async () => {
    readEntered.resolve();
    await releaseRead.promise;
  });

  const buffer = [userLoad("skill", "private-skill-id")];
  const pending = openerA.completeCommand(buffer);
  await readEntered.promise;
  buffer[0].cause = "automatic";
  buffer.length = 0;
  releaseRead.resolve();

  const result = await pending;
  assert.equal(result.counted, true);
  assert.equal(result.state.uses, 10);
  assert.equal(result.message, "ask-author");
  assert.equal(store.counts.replaces, 1);

  const persisted = await openerB.read();
  assert.deepEqual(persisted, { ...newStarState, uses: 10 });
  assert.equal(store.text.includes("private-skill-id"), false);
});

test("count and message still use the latest locked state when another opener advances past use 5 or 10", async () => {
  const store = makeControlledLockedFile({ ...newStarState, uses: 4 });
  const openerA = openStarCommandState(store.file);
  const openerB = openStarCommandState(store.file);

  const firstReadEntered = makeDeferred();
  const releaseFirstRead = makeDeferred();
  store.onNextRead(async () => {
    firstReadEntered.resolve();
    await releaseFirstRead.promise;
  });

  const bufferA = [userLoad("belt", "belt-a")];
  const bufferB = [userLoad("belt", "belt-b")];

  const first = openerA.completeCommand(bufferA);
  await firstReadEntered.promise;

  // B starts while A holds the lock; mutate both buffers before A finishes.
  const second = openerB.completeCommand(bufferB);
  bufferA[0].cause = "automatic";
  bufferB.length = 0;
  releaseFirstRead.resolve();

  const [resA, resB] = await Promise.all([first, second]);
  assert.equal(store.counts.maxActiveLocks, 1);
  assert.equal(store.counts.replaces, 2);

  assert.equal(resA.counted, true);
  assert.equal(resA.state.uses, 5);
  assert.equal(resA.message, "ask-tool-belts");

  assert.equal(resB.counted, true);
  assert.equal(resB.state.uses, 6);
  assert.equal(resB.message, null);

  const verifier = openStarCommandState(store.file);
  assert.deepEqual(await verifier.read(), { ...newStarState, uses: 6 });

  // Now check an automatic reload queued behind a user load at use 9.
  const storeTen = makeControlledLockedFile({ ...newStarState, uses: 9 });
  const openerTenA = openStarCommandState(storeTen.file);
  const openerTenB = openStarCommandState(storeTen.file);

  const tenReadEntered = makeDeferred();
  const releaseTenRead = makeDeferred();
  storeTen.onNextRead(async () => {
    tenReadEntered.resolve();
    await releaseTenRead.promise;
  });

  const tenUserBuffer = [userLoad("belt", "belt-ten")];
  const tenAutoBuffer = [autoLoad("belt", "belt-ten")];

  const tenth = openerTenA.completeCommand(tenUserBuffer);
  await tenReadEntered.promise;
  const queuedAuto = openerTenB.completeCommand(tenAutoBuffer);
  tenUserBuffer.length = 0;
  tenAutoBuffer[0].cause = "user";
  releaseTenRead.resolve();

  const [resTen, resAuto] = await Promise.all([tenth, queuedAuto]);
  assert.equal(storeTen.counts.replaces, 1);
  assert.equal(resTen.counted, true);
  assert.equal(resTen.state.uses, 10);
  assert.equal(resTen.message, "ask-author");
  assert.equal(resAuto.counted, false);
  assert.equal(resAuto.state.uses, 10);
  assert.equal(resAuto.message, null);

  const verifierTen = openStarCommandState(storeTen.file);
  assert.deepEqual(await verifierTen.read(), { ...newStarState, uses: 10 });
});

test("rejects non-array input before acquiring lock, reading, or writing", async () => {
  const store = makeControlledLockedFile({ ...newStarState, uses: 4 });
  const opener = openStarCommandState(store.file);

  await assert.rejects(() => opener.completeCommand(null), TypeError);
  await assert.rejects(() => opener.completeCommand(undefined), TypeError);
  await assert.rejects(() => opener.completeCommand({}), TypeError);
  assert.deepEqual(store.counts, {
    reads: 0,
    replaces: 0,
    locks: 0,
    maxActiveLocks: 0,
  });
});

test("persists no event details in state file", async () => {
  const store = makeControlledLockedFile({ ...newStarState, uses: 4 });
  const opener = openStarCommandState(store.file);

  await opener.completeCommand([userLoad("skill", "do-not-persist-this-id")]);

  const raw = JSON.parse(store.text);
  assert.deepEqual(Object.keys(raw).sort(), [
    "dontAskAgain",
    "thanked",
    "toolBeltsStarred",
    "uses",
    "version",
  ]);
  assert.equal(store.text.includes("do-not-persist-this-id"), false);
  assert.equal(store.text.includes("2026-12-30T10:00:00.000Z"), false);
});
