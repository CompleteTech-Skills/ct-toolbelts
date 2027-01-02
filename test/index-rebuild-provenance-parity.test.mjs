import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const TARGET_ID =
  'skill:["repo","github.com/example-org/parity-fixtures","skills/revisioned"]';
const PRIVATE_ID =
  'skill:["repo","github.com/example-org/parity-fixtures","skills/private"]';
const WITHDRAWN_ID =
  'skill:["repo","github.com/example-org/parity-fixtures","skills/withdrawn"]';
const FIRST_SCOPE = "fixture:first-batch";
const CURRENT_SCOPE = "fixture:current-batch";
const WITHDRAWN_SCOPE = "fixture:withdrawn";
const category = (value, origin) => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "revisioned parity fixture",
    version: overrides.version ?? "1.0.0",
    kind: { value: "skill", origin: "stated" },
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    sources: {
      value: overrides.sources ?? ["fixture-catalog"],
      origin: "stated",
    },
    private: overrides.private ?? false,
    mayBeSaved: true,
  };
}

function firstBatch() {
  return [
    entry(TARGET_ID, {
      category: category("security", "worked-out"),
      tasks: category(
        [{ verb: "audit", object: "parity manifests" }],
        "worked-out",
      ),
    }),
    entry(PRIVATE_ID, {
      name: "unrelated private fixture",
      version: "4.1.0",
      category: category("documents-and-files", "stated"),
      private: true,
      sources: ["private-fixture-catalog"],
    }),
    entry(WITHDRAWN_ID, {
      name: "withdrawn scope fixture",
      category: category("other", "worked-out"),
      sources: ["withdrawn-fixture-catalog"],
    }),
  ];
}

function currentBatch() {
  return [
    entry(TARGET_ID, {
      version: "2.0.0",
      category: category("security", "stated"),
      tasks: category(
        [{ verb: "audit", object: "parity manifests" }],
        "stated",
      ),
    }),
    entry(PRIVATE_ID, {
      name: "unrelated private fixture",
      version: "4.1.0",
      category: category("documents-and-files", "stated"),
      private: true,
      sources: ["private-fixture-catalog"],
    }),
  ];
}

function visibleState(index) {
  return {
    target: index.get(TARGET_ID),
    private: index.get(PRIVATE_ID),
    withdrawn: index.get(WITHDRAWN_ID),
    all: index.all(),
    shareable: index.shareable(),
    securitySearch: searchIndex(index.all(), {
      filters: { category: "security" },
    }).hits.map((hit) => hit.id),
    taskSearch: searchIndex(index.all(), {
      filters: { task: "audit parity" },
    }).hits.map((hit) => hit.id),
    retiredSearch: searchIndex(index.all(), {
      text: "withdrawnquartzfixture",
    }).hits.map((hit) => hit.id),
  };
}

test("index deletion and rebuild preserve identical stated and inferred values", async () => {
  const file = {
    text: undefined,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
  const live = await openLocalIndex(file);
  const initial = firstBatch();
  await live.replaceScopes([
    { scope: FIRST_SCOPE, entries: initial.slice(0, 2) },
    { scope: WITHDRAWN_SCOPE, entries: [initial[2]] },
  ]);

  const revised = currentBatch();
  await live.replaceScopes([
    { scope: FIRST_SCOPE, entries: [] },
    { scope: CURRENT_SCOPE, entries: revised },
    { scope: WITHDRAWN_SCOPE, entries: [] },
  ]);

  const currentTarget = live.get(TARGET_ID);
  assert.deepEqual(currentTarget?.category, category("security", "stated"));
  assert.deepEqual(
    currentTarget?.tasks,
    category([{ verb: "audit", object: "parity manifests" }], "stated"),
  );
  assert.equal(currentTarget?.version, "2.0.0");
  assert.equal(currentTarget?.private, false);
  assert.equal(currentTarget?.mayBeSaved, true);

  const reopened = await openLocalIndex(file);
  const rebuilt = await openLocalIndex({
    async read() {
      return undefined;
    },
    async replace() {},
  });
  await rebuilt.replaceScopes([{ scope: CURRENT_SCOPE, entries: revised }]);

  const liveState = visibleState(live);
  assert.deepEqual(visibleState(reopened), liveState);
  assert.deepEqual(visibleState(rebuilt), liveState);
  assert.equal(liveState.target.id, TARGET_ID);
  assert.deepEqual(liveState.target.category, category("security", "stated"));
  assert.deepEqual(
    liveState.target.tasks,
    category([{ verb: "audit", object: "parity manifests" }], "stated"),
  );
  assert.equal(liveState.target.version, "2.0.0");
  assert.equal(liveState.target.private, false);
  assert.equal(liveState.target.mayBeSaved, true);
  assert.equal(liveState.private.private, true);
  assert.equal(liveState.private.mayBeSaved, true);
  assert.deepEqual(
    liveState.shareable.map((item) => item.id),
    [TARGET_ID],
  );
  assert.equal(liveState.withdrawn, undefined);
  assert.deepEqual(liveState.securitySearch, [TARGET_ID]);
  assert.deepEqual(liveState.taskSearch, [TARGET_ID]);
  assert.deepEqual(liveState.retiredSearch, []);
});
