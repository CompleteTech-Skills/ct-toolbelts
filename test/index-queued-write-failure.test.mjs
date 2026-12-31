import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    kind: marked("skill"),
    sources: marked([options.source ?? "catalog"]),
    private: options.private ?? false,
    mayBeSaved: true,
    ...(options.version === undefined ? {} : { version: options.version }),
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function controlledFile() {
  let text;
  const attempts = [];
  const gates = [];
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        const gate = gates.shift();
        attempts.push(JSON.parse(next));
        if (gate) {
          gate.entered.resolve();
          await gate.finish.promise;
          if (gate.error) throw gate.error;
        }
        text = next;
      },
    },
    attempts,
    gateNext() {
      const gate = { entered: deferred(), finish: deferred() };
      gates.push(gate);
      return gate;
    },
    failNext(error) {
      const gate = this.gateNext();
      gate.error = error;
      return gate;
    },
    snapshot() {
      return text === undefined ? undefined : JSON.parse(text);
    },
  };
}

function records(...scopes) {
  return {
    version: 1,
    records: scopes.flatMap(([scope, entries]) =>
      entries.map((item) => ({ scope, entry: item })),
    ),
  };
}

function capture(index, scopes, ids) {
  return {
    all: index.all(),
    shareable: index.shareable(),
    outside: Object.fromEntries(
      scopes.map((scope) => [
        scope,
        Object.fromEntries(
          ids.map((id) => [id, index.getOutsideScope(scope, id)]),
        ),
      ]),
    ),
  };
}

test("queued local index writes recover after failures without leaking failed batches", async () => {
  const storage = controlledFile();
  const index = await openLocalIndex(storage.file);
  const personal = "belt:personal";
  const publicScope = "belt:public";
  const shared = entry("shared", { source: "personal-v1", private: true });
  const personalOnly = entry("personal-only", { source: "personal" });
  const publicShared = entry("shared", {
    source: "public-v1",
    private: true,
  });
  const publicOnly = entry("public-only", { source: "public" });
  const failedFirst = entry("failed-first", { source: "must-not-persist" });
  const laterPersonal = entry("shared", {
    source: "personal-v2",
    version: "2",
  });
  const middleFailure = entry("middle-failure", {
    source: "must-not-persist-either",
  });
  const laterPublic = entry("public-only", {
    source: "public-v2",
    version: "2",
  });
  const scopes = [personal, publicScope];
  const ids = [
    "shared",
    "personal-only",
    "public-only",
    "failed-first",
    "middle-failure",
  ];

  const initialGate = storage.failNext(new Error("first write failed"));
  const failedFirstWrite = index.add(personal, [failedFirst]);
  await initialGate.entered.promise;
  const queuedAfterFirstFailure = index.add(personal, [shared, personalOnly]);
  initialGate.finish.resolve();
  await assert.rejects(failedFirstWrite, /first write failed/);
  await queuedAfterFirstFailure;

  assert.deepEqual(storage.attempts[0], records([personal, [failedFirst]]));
  assert.deepEqual(
    storage.attempts[1],
    records([personal, [shared, personalOnly]]),
    "queued snapshot must be rebuilt without the failed batch",
  );
  assert.deepEqual(storage.snapshot(), storage.attempts[1]);
  assert.equal(index.get("failed-first"), undefined);
  assert.ok(index.get("shared"));

  const firstGate = storage.gateNext();
  const first = index.add(publicScope, [publicShared, publicOnly]);
  await firstGate.entered.promise;
  const middleGate = storage.failNext(new Error("middle write failed"));
  const middle = index.replaceScope(personal, [laterPersonal, middleFailure]);
  const last = index.replaceScopes([
    { scope: personal, entries: [laterPersonal] },
    { scope: publicScope, entries: [laterPublic] },
  ]);

  firstGate.finish.resolve();
  await first;
  await middleGate.entered.promise;
  middleGate.finish.resolve();
  await assert.rejects(middle, /middle write failed/);
  await last;

  assert.deepEqual(
    storage.attempts[2],
    records(
      [personal, [shared, personalOnly]],
      [publicScope, [publicShared, publicOnly]],
    ),
  );
  assert.deepEqual(
    storage.attempts[3],
    records(
      [personal, [{ ...laterPersonal, private: true }, middleFailure]],
      [publicScope, [publicOnly]],
    ),
  );
  const finalSnapshot = records(
    [personal, [laterPersonal]],
    [publicScope, [laterPublic]],
  );
  assert.deepEqual(storage.attempts[4], finalSnapshot);
  assert.deepEqual(storage.snapshot(), finalSnapshot);
  assert.equal(
    JSON.stringify(storage.snapshot()).includes("middle-failure"),
    false,
  );

  const referenceStorage = controlledFile();
  const reference = await openLocalIndex(referenceStorage.file);
  await reference.add(personal, [shared, personalOnly]);
  await reference.add(publicScope, [publicShared, publicOnly]);
  await reference.replaceScopes([
    { scope: personal, entries: [laterPersonal] },
    { scope: publicScope, entries: [laterPublic] },
  ]);

  const reopened = await openLocalIndex(storage.file);
  assert.deepEqual(
    capture(index, scopes, ids),
    capture(reference, scopes, ids),
  );
  assert.deepEqual(
    capture(reopened, scopes, ids),
    capture(reference, scopes, ids),
  );
  assert.deepEqual(index.getOutsideScope(personal, "shared"), undefined);
  assert.deepEqual(
    index.getOutsideScope(publicScope, "shared")?.sources.value,
    ["personal-v2"],
  );
  assert.equal(index.get("middle-failure"), undefined);
  assert.equal(index.get("failed-first"), undefined);
});
