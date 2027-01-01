import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  kind: marked("skill"),
  sources: marked(options.sources ?? ["listing"]),
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function instrumentedFile(initial) {
  let text = initial;
  let replaceGate;
  let replaceEntered;
  const counts = { reads: 0, locks: 0, replaces: 0 };

  const snapshot = () => ({ ...counts });

  return {
    counts,
    snapshot,
    getText: () => text,
    pauseNextReplace() {
      const gate = deferred();
      const entered = deferred();
      replaceGate = gate;
      replaceEntered = entered;
      return {
        entered: entered.promise,
        release: () => gate.resolve(),
      };
    },
    file: {
      async read() {
        counts.reads += 1;
        return text;
      },
      async withLock(operation) {
        counts.locks += 1;
        return operation();
      },
      async replace(value) {
        counts.replaces += 1;
        if (replaceGate) {
          const gate = replaceGate;
          const entered = replaceEntered;
          replaceGate = undefined;
          replaceEntered = undefined;
          entered?.resolve();
          await gate.promise;
        }
        text = value;
      },
    },
  };
}

function sparseArray(length, populated) {
  const arr = new Array(length);
  for (const [index, value] of Object.entries(populated)) {
    arr[Number(index)] = value;
  }
  return arr;
}

function inheritedSlotArray(slotIndex, inheritedValue, ownEntries = {}) {
  const proto = Object.create(Array.prototype);
  proto[slotIndex] = inheritedValue;
  const arr = new Array(
    Math.max(
      slotIndex + 1,
      ...Object.keys(ownEntries).map((key) => Number(key) + 1),
    ),
  );
  for (const [index, value] of Object.entries(ownEntries)) {
    arr[Number(index)] = value;
  }
  Object.setPrototypeOf(arr, proto);
  return arr;
}

const METHODS = [
  { name: "add", call: (index, scope, entries) => index.add(scope, entries) },
  {
    name: "refresh",
    call: (index, scope, entries) => index.refresh(scope, entries),
  },
  {
    name: "replaceScope",
    call: (index, scope, entries) => index.replaceScope(scope, entries),
  },
  {
    name: "replaceScopes",
    call: (index, scope, entries) => index.replaceScopes([{ scope, entries }]),
  },
];

for (const method of METHODS) {
  test(`${method.name} rejects missing first, middle, and last entries before touching storage`, async () => {
    const cases = [
      {
        label: "first",
        entries: sparseArray(2, { 1: entry("b") }),
        position: 0,
      },
      {
        label: "middle",
        entries: sparseArray(3, { 0: entry("a"), 2: entry("c") }),
        position: 1,
      },
      {
        label: "last",
        entries: sparseArray(3, { 0: entry("a"), 1: entry("b") }),
        position: 2,
      },
    ];

    const stored = instrumentedFile();
    const index = await openLocalIndex(stored.file);
    await index.add("keep", [entry("existing")]);
    const savedBefore = stored.getText();

    for (const item of cases) {
      const before = stored.snapshot();
      const scope = `scope-${item.label}`;
      await assert.rejects(
        () => method.call(index, scope, item.entries),
        (error) => {
          assert.ok(error instanceof TypeError);
          assert.ok(
            error.message.includes(scope),
            `expected scope ${scope} in ${error.message}`,
          );
          assert.ok(
            error.message.includes(String(item.position)),
            `expected position ${item.position} in ${error.message}`,
          );
          return true;
        },
        `${method.name} ${item.label}`,
      );
      assert.deepEqual(
        stored.snapshot(),
        before,
        `${method.name} ${item.label}`,
      );
      assert.equal(stored.getText(), savedBefore);
    }

    assert.equal(index.get("a"), undefined);
    assert.equal(index.get("b"), undefined);
    assert.equal(index.get("c"), undefined);
    assert.equal(index.get("existing")?.id, "existing");
  });

  test(`${method.name} rejects an inherited array slot before touching storage`, async () => {
    const stored = instrumentedFile();
    const index = await openLocalIndex(stored.file);
    await index.add("keep", [entry("existing")]);
    const before = stored.snapshot();
    const savedBefore = stored.getText();

    const entries = inheritedSlotArray(1, entry("inherited"), {
      0: entry("first"),
    });
    await assert.rejects(
      () => method.call(index, "inherited-scope", entries),
      (error) => {
        assert.ok(error instanceof TypeError);
        assert.ok(error.message.includes("inherited-scope"));
        assert.ok(error.message.includes("1"));
        return true;
      },
    );

    assert.deepEqual(stored.snapshot(), before);
    assert.equal(stored.getText(), savedBefore);
    assert.equal(index.get("first"), undefined);
    assert.equal(index.get("inherited"), undefined);
  });

  test(`${method.name} keeps a deliberately empty scope valid`, async () => {
    const stored = instrumentedFile();
    const index = await openLocalIndex(stored.file);
    await index.add("empty-test", [entry("temp")]);
    await method.call(index, "empty-test", []);
    if (method.name === "add") {
      assert.equal(index.get("temp")?.id, "temp");
    } else {
      assert.equal(index.get("temp"), undefined);
    }
    const reopened = await openLocalIndex(stored.file);
    if (method.name === "add") {
      assert.equal(reopened.get("temp")?.id, "temp");
    } else {
      assert.equal(reopened.get("temp"), undefined);
    }
  });
}

test("replaceScopes rejects a bad final scope while another write is queued and preserves state", async () => {
  const stored = instrumentedFile();
  const index = await openLocalIndex(stored.file);
  await index.add("saved", [entry("pub", { version: "1" })]);
  await index.add("priv", [entry("sec", { version: "1", private: true })]);
  await index.add("mem", [
    entry("ephemeral", {
      version: "1",
      mayBeSaved: false,
      description: "MEMORY-ONLY",
    }),
  ]);

  const paused = stored.pauseNextReplace();
  const inFlight = index.refresh("queued-target", [
    entry("queued", { version: "1" }),
  ]);
  await paused.entered;

  const duringInFlight = stored.snapshot();
  const badEntries = sparseArray(2, { 0: entry("ok-before-hole") });

  await assert.rejects(
    () =>
      index.replaceScopes([
        { scope: "saved", entries: [entry("should-not-replace")] },
        { scope: "priv", entries: [entry("sec", { private: false })] },
        { scope: "final-bad", entries: badEntries },
      ]),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.ok(
        error.message.includes("final-bad"),
        `expected scope final-bad in ${error.message}`,
      );
      assert.ok(
        error.message.includes("1"),
        `expected position 1 in ${error.message}`,
      );
      return true;
    },
  );

  assert.deepEqual(stored.snapshot(), duringInFlight);

  paused.release();
  await inFlight;

  assert.equal(index.get("should-not-replace"), undefined);
  assert.equal(index.get("ok-before-hole"), undefined);
  assert.equal(index.get("pub")?.version, "1");
  assert.equal(index.get("sec")?.private, true);
  assert.equal(
    index.shareable().some((item) => item.id === "sec"),
    false,
  );
  assert.equal(index.get("ephemeral")?.description, "MEMORY-ONLY");
  assert.equal(stored.getText().includes("MEMORY-ONLY"), false);
  assert.equal(index.get("queued")?.version, "1");

  await index.refresh("later", [entry("after-rejection", { version: "1" })]);
  assert.equal(index.get("after-rejection")?.version, "1");

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(
    reopened.all().map((item) => item.id),
    ["after-rejection", "pub", "queued", "sec"],
  );
  assert.equal(reopened.get("sec")?.private, true);
  assert.equal(reopened.get("ephemeral"), undefined);
  assert.equal(reopened.get("should-not-replace"), undefined);
  assert.equal(reopened.get("ok-before-hole"), undefined);
});
