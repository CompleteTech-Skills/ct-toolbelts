import assert from "node:assert/strict";
import test from "node:test";
import { searchBelts } from "../packages/core/src/belt-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEntry(overrides = {}) {
  return {
    id: overrides.id ?? "belt:example",
    name: overrides.name ?? "Example belt",
    kind: overrides.kind ?? { value: "belt", origin: "stated" },
    sources: overrides.sources ?? {
      value: ["https://example.test/belt"],
      origin: "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description !== undefined
      ? { description: overrides.description }
      : {}),
    ...(overrides.tasks !== undefined ? { tasks: overrides.tasks } : {}),
    ...(overrides.useCases !== undefined
      ? { useCases: overrides.useCases }
      : {}),
  };
}

function makeCandidate(source, entryOverrides = {}) {
  return { source, entry: makeEntry(entryOverrides) };
}

function makeFixture() {
  const needs = ["review pull requests", "run tests"];
  const local = [
    makeCandidate("saved", {
      id: "belt:saved-review",
      name: "Saved Review",
      tasks: {
        value: [{ verb: "review", object: "pull requests" }],
        origin: "stated",
      },
      useCases: {
        value: ["Check diffs before merge"],
        origin: "stated",
      },
    }),
    makeCandidate("imported", {
      id: "belt:imported-full",
      name: "Imported Full",
      tasks: {
        value: [
          { verb: "review", object: "pull requests" },
          { verb: "run", object: "tests" },
        ],
        origin: "stated",
      },
    }),
  ];
  const publicEntries = [
    makeEntry({
      id: "belt:public-full",
      name: "Public Full",
      tasks: {
        value: [
          { verb: "review", object: "pull requests" },
          { verb: "run", object: "tests" },
        ],
        origin: "stated",
      },
    }),
  ];
  return { needs, local, publicEntries };
}

test("answers complete-coverage search using needs captured before local wait", async () => {
  const live = makeFixture();
  const control = makeFixture();
  const localGate = deferred();
  const publicGate = deferred();
  let publicStarted = false;

  const pending = searchBelts({
    needs: live.needs,
    local: () => localGate.promise,
    publicBelts: () => {
      publicStarted = true;
      return publicGate.promise;
    },
  });

  // Mutate the query array while local retrieval is still pending.
  live.needs.splice(0, live.needs.length, "resize images", "send email");
  assert.equal(publicStarted, false);

  localGate.resolve(live.local);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(publicStarted, true);

  publicGate.resolve(live.publicEntries);
  const actual = await pending;
  const expected = await searchBelts({
    needs: control.needs,
    local: async () => control.local,
    publicBelts: async () => control.publicEntries,
  });

  assert.equal(actual.next, "offer-belt");
  assert.deepEqual(actual, expected);

  // Subsequent search observes the updated needs array.
  const subsequent = await searchBelts({
    needs: live.needs,
    local: async () => live.local,
    publicBelts: async () => live.publicEntries,
  });
  assert.equal(subsequent.next, "single-items");
  assert.deepEqual(subsequent.matches, []);
});

test("snapshots nested local tasks before public wait for complete coverage", async () => {
  const live = makeFixture();
  const control = makeFixture();
  const publicGate = deferred();
  const publicReady = deferred();

  const pending = searchBelts({
    needs: live.needs,
    local: async () => live.local,
    publicBelts: () => {
      publicReady.resolve();
      return publicGate.promise;
    },
  });

  await publicReady.promise;

  // Mutate nested local tasks and the returned candidate array while public is pending.
  live.local[1].entry.tasks.value[0].verb = "archive";
  live.local[1].entry.tasks.value[0].object = "emails";
  live.local[1].entry.tasks.value.splice(1);
  live.local[0].entry.tasks.value.push({ verb: "run", object: "tests" });
  live.local[0].entry.useCases.value[0] = "Changed use case";
  live.local.push(
    makeCandidate("saved", {
      id: "belt:saved-late",
      name: "AAA Late Saved",
      tasks: {
        value: [
          { verb: "review", object: "pull requests" },
          { verb: "run", object: "tests" },
        ],
        origin: "stated",
      },
    }),
  );

  publicGate.resolve(live.publicEntries);
  const actual = await pending;
  const expected = await searchBelts({
    needs: control.needs,
    local: async () => control.local,
    publicBelts: async () => control.publicEntries,
  });

  assert.equal(actual.next, "offer-belt");
  assert.deepEqual(
    actual.matches.map((m) => m.candidate.entry.id),
    ["belt:imported-full", "belt:public-full", "belt:saved-review"],
  );
  assert.deepEqual(actual, expected);

  // Subsequent search sees the mutated local candidates and nested tasks.
  const subsequent = await searchBelts({
    needs: live.needs,
    local: async () => live.local,
    publicBelts: async () => live.publicEntries,
  });
  assert.deepEqual(
    subsequent.matches.map((m) => m.candidate.entry.id),
    ["belt:saved-late", "belt:saved-review", "belt:public-full"],
  );
});

test("preserves partial coverage, missing text, and ranking against untouched control", async () => {
  const makePartialFixture = () => ({
    needs: ["convert pdf", "summarize report", "send email"],
    local: [
      makeCandidate("saved", {
        id: "belt:saved-docs",
        name: "Docs Helper",
        tasks: {
          value: [{ verb: "convert", object: "pdf files" }],
          origin: "stated",
        },
      }),
      makeCandidate("imported", {
        id: "belt:imported-office",
        name: "Imported Office",
        tasks: {
          value: [
            { verb: "convert", object: "pdf files" },
            { verb: "summarize", object: "reports" },
          ],
          origin: "stated",
        },
      }),
    ],
    publicEntries: [
      makeEntry({
        id: "belt:public-mail",
        name: "Public Mail",
        tasks: {
          value: [{ verb: "send", object: "email" }],
          origin: "stated",
        },
      }),
    ],
  });

  const live = makePartialFixture();
  const control = makePartialFixture();
  const localGate = deferred();
  const publicGate = deferred();
  const publicReady = deferred();

  const pending = searchBelts({
    needs: live.needs,
    local: () => localGate.promise,
    publicBelts: () => {
      publicReady.resolve();
      return publicGate.promise;
    },
  });

  // Change needs during local retrieval.
  live.needs.push("archive invoice");
  localGate.resolve(live.local);

  await publicReady.promise;

  // Change nested local tasks while public retrieval is pending so saved would
  // cover everything and imported would lose all matches if not snapshotted.
  live.local[0].entry.tasks.value.push(
    { verb: "summarize", object: "reports" },
    { verb: "send", object: "email" },
    { verb: "archive", object: "invoices" },
  );
  live.local[1].entry.tasks.value[0] = { verb: "resize", object: "images" };
  live.local[1].entry.tasks.value[1] = { verb: "crop", object: "photos" };

  publicGate.resolve(live.publicEntries);
  const actual = await pending;
  const expected = await searchBelts({
    needs: control.needs,
    local: async () => control.local,
    publicBelts: async () => control.publicEntries,
  });

  assert.equal(actual.next, "offer-partial");
  assert.deepEqual(
    actual.matches.map((m) => m.candidate.entry.id),
    ["belt:saved-docs", "belt:imported-office", "belt:public-mail"],
  );
  assert.deepEqual(actual.matches[0].missing, [
    "summarize report",
    "send email",
  ]);
  assert.equal(
    actual.message,
    'No belt covers every need. Top saved-first match "Docs Helper" is missing: summarize report, send email.',
  );
  assert.deepEqual(actual, expected);

  // Subsequent search sees both updated needs and updated local tasks.
  const subsequent = await searchBelts({
    needs: live.needs,
    local: async () => live.local,
    publicBelts: async () => live.publicEntries,
  });
  assert.equal(subsequent.next, "offer-belt");
  assert.deepEqual(
    subsequent.matches.map((m) => m.candidate.entry.id),
    ["belt:saved-docs", "belt:public-mail"],
  );
});

test("keeps snapshot under public failure and reflects updates on next search", async () => {
  const makePartialFixture = () => ({
    needs: ["lint typescript", "run tests"],
    local: [
      makeCandidate("saved", {
        id: "belt:saved-lint",
        name: "Lint Kit",
        tasks: {
          value: [{ verb: "lint", object: "typescript" }],
          origin: "stated",
        },
      }),
    ],
  });

  const live = makePartialFixture();
  const control = makePartialFixture();
  const localGate = deferred();
  const publicGate = deferred();
  const publicReady = deferred();

  const pending = searchBelts({
    needs: live.needs,
    local: () => localGate.promise,
    publicBelts: () => {
      publicReady.resolve();
      return publicGate.promise;
    },
  });

  live.needs.pop();
  localGate.resolve(live.local);

  await publicReady.promise;
  live.local[0].entry.tasks.value[0].object = "python";
  live.local[0].entry.name = "Changed Kit";

  publicGate.reject(new Error("public index unreachable"));
  const actual = await pending;
  const expected = await searchBelts({
    needs: control.needs,
    local: async () => control.local,
    publicBelts: async () => {
      throw new Error("public index unreachable");
    },
  });

  assert.equal(actual.publicUnavailable, true);
  assert.equal(actual.next, "offer-partial");
  assert.deepEqual(actual.matches[0].missing, ["run tests"]);
  assert.equal(
    actual.message,
    'No belt covers every need. Top saved-first match "Lint Kit" is missing: run tests. Public belts are unavailable.',
  );
  assert.deepEqual(actual, expected);

  const subsequent = await searchBelts({
    needs: live.needs,
    local: async () => live.local,
    publicBelts: async () => {
      throw new Error("public index unreachable");
    },
  });
  assert.equal(subsequent.publicUnavailable, true);
  assert.equal(subsequent.next, "single-items");
  assert.deepEqual(subsequent.matches, []);
});

test("captures needs and local candidates even when suppliers mutate synchronously", async () => {
  const live = makeFixture();
  const control = makeFixture();

  const actual = await searchBelts({
    needs: live.needs,
    local: async () => {
      live.needs.length = 0;
      live.needs.push("unrelated task");
      return live.local;
    },
    publicBelts: async () => {
      live.local[1].entry.tasks.value[0].object = "documents";
      live.local[0].entry.name = "Mutated Name";
      return live.publicEntries;
    },
  });

  const expected = await searchBelts({
    needs: control.needs,
    local: async () => control.local,
    publicBelts: async () => control.publicEntries,
  });

  assert.deepEqual(actual, expected);
});
