import test from "node:test";
import assert from "node:assert/strict";
import { openStarCommandState } from "../packages/core/src/star-command-state.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

function makeControlledLockedFile(initialState = null) {
  let stored = initialState === null ? null : writeStarState(initialState);
  let locked = Promise.resolve();
  let reads = 0;
  let replaces = 0;
  let locks = 0;
  let activeLocks = 0;
  let maxActiveLocks = 0;
  let nextReplaceError = null;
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
      if (nextReplaceError) {
        const error = nextReplaceError;
        nextReplaceError = null;
        throw error;
      }
      replaces += 1;
      stored = text;
    },
    async withLock(action) {
      locks += 1;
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
    onNextRead(hook) {
      beforeRead = hook;
    },
    failNextReplace(error) {
      nextReplaceError = error;
    },
  };
}

function userLoad(round = 1, id = "sample-belt") {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "user",
    time: `2026-12-30T10:00:${String(round).padStart(2, "0")}.000Z`,
    round,
  };
}

function autoReload(round = 1, id = "sample-belt") {
  return {
    type: "load",
    item: { kind: "belt", id },
    cause: "automatic",
    time: `2026-12-30T10:01:${String(round).padStart(2, "0")}.000Z`,
    round,
  };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function assertSingleThanks(messages) {
  const thanksCount = messages.filter((message) => message === "thank").length;
  assert.equal(thanksCount, 1);
}

const projectReminderBoundaries = [5, 15, 25];

test("notice before command with straight-away timing credits author at the boundary use", async (t) => {
  for (const boundary of projectReminderBoundaries) {
    await t.test(`boundary use ${boundary}`, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: boundary - 1,
      });
      const messages = [];

      const notice = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      messages.push(notice.message);
      assert.deepEqual(notice, {
        state: {
          version: 1,
          uses: boundary - 1,
          toolBeltsStarred: true,
          thanked: true,
          dontAskAgain: false,
        },
        message: "thank",
      });

      const boundaryCommand = await openStarCommandState(
        store.file,
      ).completeCommand([userLoad(1)]);
      messages.push(boundaryCommand.message);
      assert.deepEqual(boundaryCommand, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: true,
          thanked: true,
          dontAskAgain: false,
        },
        counted: true,
        message: "credit-author",
      });

      const replacesBeforeNoops = store.counts.replaces;
      const repeatedSame = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      const repeatedOther = await openStarCommandState(store.file).recordStar(
        "next-fifth-use",
      );
      const reload = await openStarCommandState(store.file).completeCommand([
        autoReload(2),
      ]);
      messages.push(
        repeatedSame.message,
        repeatedOther.message,
        reload.message,
      );
      assert.equal(repeatedSame.message, null);
      assert.equal(repeatedOther.message, null);
      assert.equal(reload.counted, false);
      assert.equal(reload.message, null);
      assert.equal(reload.state.uses, boundary);
      assert.equal(store.counts.replaces, replacesBeforeNoops);

      let firstAuthorCreditUse = null;
      if (boundaryCommand.message === "credit-author") {
        firstAuthorCreditUse = boundaryCommand.state.uses;
      }

      for (let use = boundary + 1; use <= boundary + 5; use++) {
        const step = await openStarCommandState(store.file).completeCommand([
          userLoad(use),
        ]);
        messages.push(step.message);
        assert.equal(step.counted, true);
        assert.equal(step.state.uses, use);
        assert.equal(
          step.message,
          use === boundary + 5 ? "credit-author" : null,
        );
      }

      assert.equal(firstAuthorCreditUse, boundary);
      assertSingleThanks(messages);
    });
  }
});

test("notice before command with next-fifth-use timing thanks at the boundary and credits five uses later", async (t) => {
  for (const boundary of projectReminderBoundaries) {
    await t.test(`boundary use ${boundary}`, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: boundary - 1,
      });
      const messages = [];

      const notice = await openStarCommandState(store.file).recordStar(
        "next-fifth-use",
      );
      messages.push(notice.message);
      assert.deepEqual(notice, {
        state: {
          version: 1,
          uses: boundary - 1,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: false,
        },
        message: null,
      });

      const boundaryCommand = await openStarCommandState(
        store.file,
      ).completeCommand([userLoad(1)]);
      messages.push(boundaryCommand.message);
      assert.deepEqual(boundaryCommand, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: true,
          thanked: true,
          dontAskAgain: false,
        },
        counted: true,
        message: "thank",
      });

      const replacesBeforeNoops = store.counts.replaces;
      const repeatedSame = await openStarCommandState(store.file).recordStar(
        "next-fifth-use",
      );
      const repeatedOther = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      const reload = await openStarCommandState(store.file).completeCommand([
        autoReload(2),
      ]);
      messages.push(
        repeatedSame.message,
        repeatedOther.message,
        reload.message,
      );
      assert.equal(repeatedSame.message, null);
      assert.equal(repeatedOther.message, null);
      assert.equal(reload.counted, false);
      assert.equal(reload.message, null);
      assert.equal(reload.state.uses, boundary);
      assert.equal(store.counts.replaces, replacesBeforeNoops);

      let firstAuthorCreditUse = null;
      for (let use = boundary + 1; use <= boundary + 5; use++) {
        const step = await openStarCommandState(store.file).completeCommand([
          userLoad(use),
        ]);
        messages.push(step.message);
        assert.equal(step.counted, true);
        assert.equal(step.state.uses, use);
        if (step.message === "credit-author" && firstAuthorCreditUse === null) {
          firstAuthorCreditUse = use;
        }
        assert.equal(
          step.message,
          use === boundary + 5 ? "credit-author" : null,
        );
      }

      const finalRepeat = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      messages.push(finalRepeat.message);
      assert.equal(finalRepeat.message, null);
      assert.equal(finalRepeat.state.thanked, true);

      assert.equal(firstAuthorCreditUse, boundary + 5);
      assertSingleThanks(messages);
    });
  }
});

test("command before notice with straight-away timing asks at boundary, thanks on notice, and credits five uses later", async (t) => {
  for (const boundary of projectReminderBoundaries) {
    await t.test(`boundary use ${boundary}`, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: boundary - 1,
      });
      const messages = [];

      const boundaryCommand = await openStarCommandState(
        store.file,
      ).completeCommand([userLoad(1)]);
      messages.push(boundaryCommand.message);
      assert.deepEqual(boundaryCommand, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: false,
          thanked: false,
          dontAskAgain: false,
        },
        counted: true,
        message: "ask-tool-belts",
      });

      const notice = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      messages.push(notice.message);
      assert.deepEqual(notice, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: true,
          thanked: true,
          dontAskAgain: false,
        },
        message: "thank",
      });

      const replacesBeforeNoops = store.counts.replaces;
      const repeatedSame = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      const repeatedOther = await openStarCommandState(store.file).recordStar(
        "next-fifth-use",
      );
      const reload = await openStarCommandState(store.file).completeCommand([
        autoReload(2),
      ]);
      messages.push(
        repeatedSame.message,
        repeatedOther.message,
        reload.message,
      );
      assert.equal(repeatedSame.message, null);
      assert.equal(repeatedOther.message, null);
      assert.equal(reload.counted, false);
      assert.equal(reload.message, null);
      assert.equal(reload.state.uses, boundary);
      assert.equal(store.counts.replaces, replacesBeforeNoops);

      let firstAuthorCreditUse = null;
      for (let use = boundary + 1; use <= boundary + 5; use++) {
        const step = await openStarCommandState(store.file).completeCommand([
          userLoad(use),
        ]);
        messages.push(step.message);
        assert.equal(step.counted, true);
        assert.equal(step.state.uses, use);
        if (step.message === "credit-author" && firstAuthorCreditUse === null) {
          firstAuthorCreditUse = use;
        }
        assert.equal(
          step.message,
          use === boundary + 5 ? "credit-author" : null,
        );
      }

      assert.equal(firstAuthorCreditUse, boundary + 5);
      assertSingleThanks(messages);
    });
  }
});

test("command before notice with next-fifth-use timing thanks five uses later and credits ten uses later", async (t) => {
  for (const boundary of projectReminderBoundaries) {
    await t.test(`boundary use ${boundary}`, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: boundary - 1,
      });
      const messages = [];

      const boundaryCommand = await openStarCommandState(
        store.file,
      ).completeCommand([userLoad(1)]);
      messages.push(boundaryCommand.message);
      assert.deepEqual(boundaryCommand, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: false,
          thanked: false,
          dontAskAgain: false,
        },
        counted: true,
        message: "ask-tool-belts",
      });

      const notice = await openStarCommandState(store.file).recordStar(
        "next-fifth-use",
      );
      messages.push(notice.message);
      assert.deepEqual(notice, {
        state: {
          version: 1,
          uses: boundary,
          toolBeltsStarred: true,
          thanked: false,
          dontAskAgain: false,
        },
        message: null,
      });

      const replacesBeforeNoops = store.counts.replaces;
      const repeatedBeforeThanks = await openStarCommandState(
        store.file,
      ).recordStar("next-fifth-use");
      const reload = await openStarCommandState(store.file).completeCommand([
        autoReload(2),
      ]);
      messages.push(repeatedBeforeThanks.message, reload.message);
      assert.equal(repeatedBeforeThanks.message, null);
      assert.equal(repeatedBeforeThanks.state.thanked, false);
      assert.equal(reload.counted, false);
      assert.equal(reload.message, null);
      assert.equal(reload.state.uses, boundary);
      assert.equal(store.counts.replaces, replacesBeforeNoops);

      let firstAuthorCreditUse = null;
      for (let use = boundary + 1; use <= boundary + 10; use++) {
        const step = await openStarCommandState(store.file).completeCommand([
          userLoad(use),
        ]);
        messages.push(step.message);
        assert.equal(step.counted, true);
        assert.equal(step.state.uses, use);
        if (use === boundary + 5) {
          assert.equal(step.message, "thank");
          assert.equal(step.state.thanked, true);
          const replacesAfterThanks = store.counts.replaces;
          const repeatedAfterThanks = await openStarCommandState(
            store.file,
          ).recordStar("straight-away");
          messages.push(repeatedAfterThanks.message);
          assert.equal(repeatedAfterThanks.message, null);
          assert.equal(repeatedAfterThanks.state.thanked, true);
          assert.equal(store.counts.replaces, replacesAfterThanks);
        } else if (use === boundary + 10) {
          assert.equal(step.message, "credit-author");
          firstAuthorCreditUse = use;
        } else {
          assert.equal(step.message, null);
        }
      }

      assert.equal(firstAuthorCreditUse, boundary + 10);
      assertSingleThanks(messages);
    });
  }
});

test("overlapping notice and boundary command serialize through the controlled lock", async (t) => {
  const cases = [
    {
      name: "notice holds lock, straight-away timing",
      first: "notice",
      timing: "straight-away",
      expectedFirst: "thank",
      expectedSecond: "credit-author",
      expectedFirstCreditUse: 5,
      expectedThankedAfterPair: true,
    },
    {
      name: "notice holds lock, next-fifth-use timing",
      first: "notice",
      timing: "next-fifth-use",
      expectedFirst: null,
      expectedSecond: "thank",
      expectedFirstCreditUse: 10,
      expectedThankedAfterPair: true,
    },
    {
      name: "command holds lock, straight-away timing",
      first: "command",
      timing: "straight-away",
      expectedFirst: "ask-tool-belts",
      expectedSecond: "thank",
      expectedFirstCreditUse: 10,
      expectedThankedAfterPair: true,
    },
    {
      name: "command holds lock, next-fifth-use timing",
      first: "command",
      timing: "next-fifth-use",
      expectedFirst: "ask-tool-belts",
      expectedSecond: null,
      expectedFirstCreditUse: 15,
      expectedThankedAfterPair: false,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const store = makeControlledLockedFile({
        ...newStarState,
        uses: 4,
      });
      const firstHandle = openStarCommandState(store.file);
      const secondHandle = openStarCommandState(store.file);
      const readStarted = createDeferred();
      const releaseRead = createDeferred();
      store.onNextRead(async () => {
        readStarted.resolve();
        await releaseRead.promise;
      });

      const firstPromise =
        scenario.first === "notice"
          ? firstHandle.recordStar(scenario.timing)
          : firstHandle.completeCommand([userLoad(1)]);
      await readStarted.promise;

      const secondPromise =
        scenario.first === "notice"
          ? secondHandle.completeCommand([userLoad(1)])
          : secondHandle.recordStar(scenario.timing);
      releaseRead.resolve();

      const [firstResult, secondResult] = await Promise.all([
        firstPromise,
        secondPromise,
      ]);
      assert.equal(store.counts.maxActiveLocks, 1);
      assert.equal(firstResult.message, scenario.expectedFirst);
      assert.equal(secondResult.message, scenario.expectedSecond);
      assert.equal(store.state.uses, 5);
      assert.equal(store.state.toolBeltsStarred, true);
      assert.equal(store.state.thanked, scenario.expectedThankedAfterPair);

      const messages = [firstResult.message, secondResult.message];
      const reload = await openStarCommandState(store.file).completeCommand([
        autoReload(2),
      ]);
      messages.push(reload.message);
      assert.equal(reload.counted, false);
      assert.equal(reload.message, null);
      assert.equal(reload.state.uses, 5);

      let firstCreditUse = secondResult.message === "credit-author" ? 5 : null;
      for (let use = 6; use <= 15; use++) {
        const step = await openStarCommandState(store.file).completeCommand([
          userLoad(use),
        ]);
        messages.push(step.message);
        if (step.message === "credit-author" && firstCreditUse === null) {
          firstCreditUse = use;
        }
      }

      const repeated = await openStarCommandState(store.file).recordStar(
        "straight-away",
      );
      messages.push(repeated.message);
      assert.equal(repeated.message, null);
      assert.equal(firstCreditUse, scenario.expectedFirstCreditUse);
      assertSingleThanks(messages);
    });
  }
});

test("switching from next-fifth-use to straight-away before the fifth use thanks once and credits next", async () => {
  const store = makeControlledLockedFile({
    ...newStarState,
    uses: 4,
  });
  const messages = [];

  const fifth = await openStarCommandState(store.file).completeCommand([
    userLoad(1),
  ]);
  messages.push(fifth.message);
  assert.equal(fifth.message, "ask-tool-belts");

  const deferredNotice = await openStarCommandState(store.file).recordStar(
    "next-fifth-use",
  );
  messages.push(deferredNotice.message);
  assert.equal(deferredNotice.message, null);
  assert.equal(deferredNotice.state.thanked, false);

  const reload = await openStarCommandState(store.file).completeCommand([
    autoReload(2),
  ]);
  messages.push(reload.message);
  assert.equal(reload.counted, false);
  assert.equal(reload.message, null);

  const immediateNotice = await openStarCommandState(store.file).recordStar(
    "straight-away",
  );
  messages.push(immediateNotice.message);
  assert.equal(immediateNotice.message, "thank");
  assert.equal(immediateNotice.state.thanked, true);

  for (let use = 6; use <= 9; use++) {
    const step = await openStarCommandState(store.file).completeCommand([
      userLoad(use),
    ]);
    messages.push(step.message);
    assert.equal(step.message, null);
  }

  const tenth = await openStarCommandState(store.file).completeCommand([
    userLoad(10),
  ]);
  messages.push(tenth.message);
  assert.equal(tenth.message, "credit-author");

  const repeated = await openStarCommandState(store.file).recordStar(
    "straight-away",
  );
  messages.push(repeated.message);
  assert.equal(repeated.message, null);
  assertSingleThanks(messages);
});

test("failed save during a boundary notice or command leaves state unchanged before retry", async () => {
  const store = makeControlledLockedFile({
    ...newStarState,
    uses: 4,
  });
  const messages = [];

  store.failNextReplace(new Error("simulated write failure"));
  await assert.rejects(
    () => openStarCommandState(store.file).recordStar("straight-away"),
    /simulated write failure/,
  );
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: false,
    thanked: false,
    dontAskAgain: false,
  });

  const notice = await openStarCommandState(store.file).recordStar(
    "straight-away",
  );
  messages.push(notice.message);
  assert.equal(notice.message, "thank");

  store.failNextReplace(new Error("simulated command write failure"));
  await assert.rejects(
    () => openStarCommandState(store.file).completeCommand([userLoad(1)]),
    /simulated command write failure/,
  );
  assert.deepEqual(store.state, {
    version: 1,
    uses: 4,
    toolBeltsStarred: true,
    thanked: true,
    dontAskAgain: false,
  });

  const fifth = await openStarCommandState(store.file).completeCommand([
    userLoad(1),
  ]);
  messages.push(fifth.message);
  assert.equal(fifth.message, "credit-author");
  assert.equal(fifth.state.uses, 5);
  assertSingleThanks(messages);
});
