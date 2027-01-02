import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { ingestMixedRetentionBatch } from "../packages/core/src/index-mixed-retention-batches.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const saved = { mayBeSaved: true, private: false };
const temporary = { mayBeSaved: false, private: false };
const folderId = 'skill:["repo","github.com/team/tools","skills/check"]';

function listing(source, overrides = {}) {
  return {
    source,
    name: `${source}-name`,
    listingUrl: `https://${source}.example/check`,
    repo: "github.com/team/tools",
    path: "skills/check",
    description: `${source}-description`,
    provider: `${source}-provider`,
    sourceVersion: `${source}-version`,
    tags: [`${source}-tag`],
    categories: [`${source}-category`],
    scores: [],
    ...overrides,
  };
}

function page(...listings) {
  return combineSearchResults({
    found: listings.map((item) => ({
      source: item.source,
      results: [item],
      more: false,
    })),
    skipped: [],
  });
}

async function setup() {
  const writes = [];
  const file = {
    async read() {
      return writes.at(-1);
    },
    async replace(text) {
      writes.push(text);
    },
  };
  return { file, writes, index: await openLocalIndex(file) };
}

test("only the saved site's original fields reach storage in either order", async () => {
  const keep = listing("zulu", {
    repo: "github.com/TEAM/tools",
    provider: undefined,
  });
  const session = listing("alpha", { categories: ["security"] });
  const unknown = listing("bravo");
  const permissions = new Map([
    ["alpha", temporary],
    ["zulu", saved],
  ]);
  let previous;
  for (const items of [
    [session, unknown, keep],
    [keep, unknown, session],
  ]) {
    const { file, writes, index } = await setup();
    const combined = page(...items);
    assert.equal(combined.results.length, 1);
    // Vary the original listing sequence even if the combiner sorts it.
    combined.results[0].listings = items;
    const before = structuredClone(combined);
    const result = await ingestMixedRetentionBatch(
      index,
      "search",
      combined,
      permissions,
    );
    assert.deepEqual(combined, before);
    assert.deepEqual(result.unresolvedSources, ["bravo"]);
    const live = index.get(folderId);
    assert.deepEqual(live.sources.value, ["alpha", "zulu"]);
    assert.equal(live.provider.value, "alpha-provider");
    assert.equal(live.category.value, "security");
    assert.deepEqual(index.shareable(), [live]);

    const expected = {
      id: folderId,
      name: "zulu-name",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["zulu"], origin: "stated" },
      description: "zulu-description",
      version: "zulu-version",
      sourceTags: ["zulu-tag"],
      sourceCategories: ["zulu-category"],
      ...saved,
    };
    const scope = (source) =>
      result.batches.find((batch) => batch.source === source).scope;
    assert.notEqual(scope("alpha"), scope("zulu"));
    for (const text of writes) {
      assert.deepEqual(JSON.parse(text).records, [
        { scope: scope("zulu"), entry: expected },
      ]);
      assert.doesNotMatch(text, /alpha|bravo|security/);
    }
    if (previous) assert.deepEqual({ result, live, writes }, previous);
    previous = { result, live, writes: [...writes] };
    assert.deepEqual((await openLocalIndex(file)).all(), [expected]);
    await index.refresh(scope("alpha"), []);
    assert.deepEqual(index.all(), [expected]);
    assert.deepEqual((await openLocalIndex(file)).shareable(), [expected]);
  }
});

test("a temporary path and version cannot supply a saved listing's identity", async () => {
  const { file, writes, index } = await setup();
  const pathless = listing("keep", {
    path: undefined,
    sourceVersion: undefined,
  });
  const combined = page(pathless, listing("session", { name: pathless.name }));
  assert.equal(combined.results.length, 1);
  await ingestMixedRetentionBatch(
    index,
    "search",
    combined,
    new Map([
      ["keep", saved],
      ["session", temporary],
    ]),
  );
  const urlId = 'skill:["url","https://keep.example/check"]';
  assert.equal(index.get(folderId).mayBeSaved, false);
  assert.equal(index.get(urlId).version, undefined);
  for (const text of writes) assert.doesNotMatch(text, /session|skills\/check/);
  assert.deepEqual((await openLocalIndex(file)).all(), [index.get(urlId)]);
});

test("private duplicates stay excluded through removal and reopen in either arrival order", async () => {
  for (const mayBeSaved of [false, true]) {
    for (const order of [
      ["hidden", "open"],
      ["open", "hidden"],
    ]) {
      const { file, writes, index } = await setup();
      const rules = new Map([
        ["open", saved],
        ["hidden", { mayBeSaved, private: true }],
      ]);
      let hiddenScope;
      for (const source of order) {
        const { batches } = await ingestMixedRetentionBatch(
          index,
          "search",
          page(listing(source, { sourceVersion: "1" })),
          rules,
        );
        if (source === "hidden") hiddenScope = batches[0].scope;
      }
      assert.deepEqual(index.get(folderId).sources.value.sort(), [
        "hidden",
        "open",
      ]);
      assert.deepEqual(index.shareable(), []);
      const records = JSON.parse(writes.at(-1)).records;
      assert.equal(records.length, mayBeSaved ? 2 : 1);
      assert.ok(records.every(({ entry }) => entry.private));
      if (!mayBeSaved) assert.doesNotMatch(writes.join(""), /hidden/);
      await index.refresh(hiddenScope, []);
      assert.deepEqual(index.get(folderId).sources.value, ["open"]);
      assert.deepEqual(index.shareable(), []);
      assert.deepEqual((await openLocalIndex(file)).shareable(), []);
    }
  }
});

test("missing permissions stay unresolved and malformed grants fail before any write", async () => {
  const { index, writes } = await setup();
  const combined = page(listing("alpha"), listing("zulu"));
  const unknown = await ingestMixedRetentionBatch(
    index,
    "search",
    combined,
    new Map([["Alpha", saved]]),
  );
  assert.deepEqual(unknown.unresolvedSources, ["alpha", "zulu"]);
  assert.deepEqual(unknown.batches, []);
  for (const invalid of [
    null,
    {},
    { private: false },
    { mayBeSaved: true },
    { ...saved, private: 0 },
    { ...saved, mayBeSaved: "false" },
    Object.create(saved),
  ]) {
    await assert.rejects(
      ingestMixedRetentionBatch(
        index,
        "search",
        combined,
        new Map([
          ["alpha", saved],
          ["zulu", invalid],
        ]),
      ),
      TypeError,
    );
  }
  assert.deepEqual(index.all(), []);
  assert.deepEqual(writes, []);
});

test("a later write failure cannot expose the private duplicate or copy its text", async () => {
  const { file, writes, index } = await setup();
  const replace = file.replace;
  file.replace = async (text) => {
    if (writes.length) throw new Error("write failed");
    await replace(text);
  };
  await assert.rejects(
    ingestMixedRetentionBatch(
      index,
      "search",
      page(listing("keep"), listing("hidden")),
      new Map([
        ["keep", saved],
        ["hidden", { ...temporary, private: true }],
      ]),
    ),
    /write failed/,
  );
  assert.doesNotMatch(writes.join(""), /hidden/);
  assert.deepEqual(index.shareable(), []);
  assert.deepEqual((await openLocalIndex(file)).shareable(), []);
});

test("concurrent pages add to the same source without losing earlier results", async () => {
  const { file, index } = await setup();
  const rules = new Map([
    ["keep", saved],
    ["session", temporary],
  ]);
  const pages = ["first", "second"].map((path) =>
    page(listing("keep", { path }), listing("session", { path })),
  );
  await Promise.all(
    pages.map((combined) =>
      ingestMixedRetentionBatch(index, "search", combined, rules),
    ),
  );
  assert.deepEqual(
    index.all().map((entry) => entry.sources.value),
    [
      ["session", "keep"],
      ["session", "keep"],
    ],
  );
  assert.deepEqual(
    (await openLocalIndex(file)).all().map((entry) => entry.sources.value),
    [["keep"], ["keep"]],
  );
});

test("a second saved source cannot pick up a temporary version and privacy stays local to the shared ID", async () => {
  const { file, index, writes } = await setup();
  const rules = new Map([
    ["first", saved],
    ["second", saved],
    ["session", { ...temporary, private: true }],
  ]);
  await ingestMixedRetentionBatch(
    index,
    "search",
    page(listing("first", { sourceVersion: undefined }), listing("session")),
    rules,
  );
  assert.equal(index.get(folderId).version, "session-version");
  assert.deepEqual(index.shareable(), []);
  const next = page(
    listing("second"),
    listing("second", { path: "skills/other", name: "other" }),
    listing("session", { sourceVersion: "session-update" }),
  );
  next.moreSources = ["second"];
  next.skipped = [
    { source: "first", reason: "timeout", message: "Timed out." },
  ];
  const result = await ingestMixedRetentionBatch(index, "search", next, rules);
  assert.deepEqual(result.moreSources, next.moreSources);
  assert.deepEqual(result.skipped, next.skipped);
  for (const text of writes) assert.doesNotMatch(text, /session|Timed out/);
  const shared = JSON.parse(writes.at(-1))
    .records.map(({ entry }) => entry)
    .filter(({ id }) => id === folderId);
  assert.deepEqual(
    shared.map((entry) => entry.sourceTags),
    [["first-tag"], ["second-tag"]],
  );
  assert.ok(
    shared.every((entry) => entry.private && !Object.hasOwn(entry, "version")),
  );
  for (const view of [index, await openLocalIndex(file)]) {
    assert.deepEqual(
      view.shareable().map(({ name }) => name),
      ["other"],
    );
  }
});

test("invalid page details fail before committing any entries", async () => {
  const { index, writes } = await setup();
  const combined = page(listing("keep"));
  const rules = new Map([["keep", saved]]);
  for (const field of ["moreSources", "skipped"]) {
    await assert.rejects(
      ingestMixedRetentionBatch(
        index,
        "search",
        { ...combined, [field]: null },
        rules,
      ),
      TypeError,
    );
  }
  assert.deepEqual(index.all(), []);
  assert.deepEqual(writes, []);
});
