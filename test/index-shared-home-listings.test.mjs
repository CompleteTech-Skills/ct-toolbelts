import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
  mergedSkillToListing,
} from "../packages/core/src/index-search-batches.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { auditListingRepresentation } from "../packages/core/src/index-entry-representation-loss.ts";
import { reportIndexFieldCompleteness } from "../packages/core/src/index-field-completeness.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const home = "https://skills.sh/";
const saved = { mayBeSaved: true, private: false };
const atlas = { name: "Atlas", source: "maps.example", installs: 7 };
const quill = { name: "Quill", source: "writing.example", installs: 11 };

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

async function domainPage(...items) {
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => items,
  });
  const response = await connector.search({ text: "tools" });
  assert.equal(response.ok, true);
  assert.equal(response.dropped, 0);
  return combineSearchResults({
    found: [{ source: connector.source, ...response }],
    skipped: [],
  });
}

test("a shared home keeps distinct names and coalesces repeat observations", async () => {
  const page = await domainPage(atlas, quill, { ...atlas, installs: 25 });
  for (const result of page.results) {
    assert.deepEqual(mergedSkillToListing(result), {
      name: result.name,
      listingUrl: home,
      sources: ["skills.sh"],
    });
  }
  const entries = entriesFromSearchResults(page, saved);
  assert.deepEqual(entries.map((entry) => entry.name).sort(), [
    "Atlas",
    "Quill",
  ]);
  assert.notEqual(entries[0].id, entries[1].id);
  for (const entry of entries) {
    assert.deepEqual(entry.sources, { value: ["skills.sh"], origin: "stated" });
    assert.equal(entry.provider, undefined);
  }

  const file = memoryFile();
  const index = await openLocalIndex(file);
  const reversed = { ...page, results: page.results.toReversed() };
  for (const batch of [page, reversed]) {
    const result = await ingestSearchBatch(index, "search", batch, saved);
    assert.deepEqual(result.rejected, []);
    assert.equal(result.entries.length, 2);
    assert.equal(index.all().length, 2);
    for (const entry of entries) assert.deepEqual(index.get(entry.id), entry);
  }
  assert.deepEqual((await openLocalIndex(file)).all(), index.all());
});

test("separate pages in either order reopen with the same searchable IDs as one page", async () => {
  const together = entriesFromSearchResults(
    await domainPage(atlas, quill),
    saved,
  );
  const pages = [await domainPage(atlas), await domainPage(quill)];
  for (const order of [pages, pages.toReversed()]) {
    const file = memoryFile();
    const index = await openLocalIndex(file);
    await Promise.all(
      order.map((page) => ingestSearchBatch(index, "search", page, saved)),
    );
    const reopened = await openLocalIndex(file);
    assert.equal(reopened.all().length, 2);
    for (const { name } of [atlas, quill]) {
      const expected = together.find((entry) => entry.name === name);
      const { hits } = searchIndex(reopened.all(), { text: name });
      assert.deepEqual(
        hits.map((hit) => hit.id),
        [expected.id],
      );
      assert.deepEqual(reopened.get(expected.id), expected);
    }
  }
});

test("private and unsaveable home listings leave the public listing unchanged", async () => {
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const first = await ingestSearchBatch(
    index,
    "search",
    await domainPage(atlas),
    saved,
  );
  const second = await ingestSearchBatch(
    index,
    "search",
    await domainPage(quill),
    {
      mayBeSaved: true,
      private: true,
    },
  );
  const temporary = await domainPage({
    name: "Comet",
    source: "sky.example",
    installs: 3,
  });
  const before = await file.read();
  await assert.rejects(
    ingestSearchBatch(index, "search", temporary, { private: true }),
    TypeError,
  );
  assert.equal(await file.read(), before);
  assert.equal(index.all().length, 2);

  const third = await ingestSearchBatch(index, "search", temporary, {
    mayBeSaved: false,
    private: true,
  });
  assert.equal(index.all().length, 3);
  assert.equal(index.get(third.entries[0].id).mayBeSaved, false);
  assert.deepEqual(index.shareable(), first.entries);
  assert.equal(await file.read(), before);
  const reopened = await openLocalIndex(file);
  assert.equal(reopened.all().length, 2);
  assert.deepEqual(reopened.shareable(), first.entries);
  assert.equal(reopened.get(second.entries[0].id).private, true);
  assert.equal(reopened.get(third.entries[0].id), undefined);
});

test("direct conversion and batch ingestion share privacy across reopen", async () => {
  const page = await domainPage(atlas);
  const listing = mergedSkillToListing(page.results[0]);
  const direct = entryFromListing(listing, saved);
  const file = memoryFile();
  await (await openLocalIndex(file)).add("search", [direct]);
  const index = await openLocalIndex(file);
  const { entries } = await ingestSearchBatch(index, "search", page, {
    ...saved,
    private: true,
  });
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.shareable(), []);
  assert.deepEqual(reopened.all(), [{ ...direct, private: true }]);
  assert.equal(entries[0].id, direct.id);
  assert.equal(
    direct.id,
    `skill:${JSON.stringify(["home", home, atlas.name])}`,
  );
});

const oldId = `skill:${JSON.stringify(["url", home])}`;

test("URL-only records retain the stricter privacy for the matching name only", async () => {
  const page = await domainPage(atlas);
  const [current] = entriesFromSearchResults(page, saved);
  const other = await domainPage(quill);
  const [publicQuill] = entriesFromSearchResults(other, saved);
  for (const wasPrivate of [false, true]) {
    const file = memoryFile();
    const old = {
      ...current,
      id: oldId,
      private: wasPrivate,
      description: "Saved",
    };
    await file.replace(
      JSON.stringify({
        version: 1,
        records: [{ scope: "search", entry: old }],
      }),
    );
    const index = await openLocalIndex(file);
    await ingestSearchBatch(index, "search", other, saved);
    await ingestSearchBatch(index, "search", page, {
      ...saved,
      private: !wasPrivate,
    });
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), [publicQuill]);
    assert.deepEqual(reopened.get(current.id), {
      ...current,
      private: true,
      description: "Saved",
    });
    assert.equal(reopened.all().length, 2);
    assert.equal(reopened.get(oldId), undefined);
    assert.equal(JSON.parse(await file.read()).records.length, 2);
  }
});

test("files containing both ID formats protect either private copy in either order", async () => {
  const [current] = entriesFromSearchResults(await domainPage(atlas), saved);
  for (const oldPrivate of [false, true]) {
    const old = {
      scope: "search",
      entry: { ...current, id: oldId, private: oldPrivate },
    };
    const named = {
      scope: "search",
      entry: { ...current, private: !oldPrivate },
    };
    for (const records of [
      [old, named],
      [named, old],
    ]) {
      const file = memoryFile();
      await file.replace(JSON.stringify({ version: 1, records }));
      const index = await openLocalIndex(file);
      assert.deepEqual(index.all(), [{ ...current, private: true }]);
      assert.deepEqual(index.shareable(), []);
    }
  }
});

test("a private legacy version protects the named version without replacing its metadata", async () => {
  const [current] = entriesFromSearchResults(await domainPage(atlas), saved);
  const old = {
    ...current,
    id: oldId,
    version: "1",
    description: "Outdated",
    private: true,
  };
  const named = { ...current, version: "2" };
  const file = memoryFile();
  const records = [named, old].map((entry) => ({ scope: "search", entry }));
  await file.replace(JSON.stringify({ version: 1, records }));
  const index = await openLocalIndex(file);
  assert.deepEqual(index.all(), [{ ...named, private: true }]);
});

test("a temporary URL-only observation protects the saved skill without saving its text", async () => {
  const [current] = entriesFromSearchResults(await domainPage(atlas), saved);
  const mirror = entryFromListing(
    { name: atlas.name, listingUrl: home, sources: ["mirror"] },
    saved,
  );
  assert.equal(mirror.id, oldId);
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("saved", [current, mirror]);
  await index.add("search", [
    {
      ...current,
      id: oldId,
      private: true,
      mayBeSaved: false,
      description: "Temporary",
    },
  ]);
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.shareable(), [mirror]);
  assert.deepEqual(reopened.get(current.id), { ...current, private: true });
});

test("removing a private scope cannot expose an older or newer copy", async () => {
  const [current] = entriesFromSearchResults(await domainPage(atlas), saved);
  for (const [first, second] of [
    [oldId, current.id],
    [current.id, oldId],
  ]) {
    const file = memoryFile();
    const records = [
      { scope: "saved", entry: { ...current, id: first } },
      { scope: "search", entry: { ...current, id: second, private: true } },
    ];
    await file.replace(JSON.stringify({ version: 1, records }));
    const index = await openLocalIndex(file);
    await index.refresh("search", []);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), []);
    assert.deepEqual(reopened.all(), [{ ...current, private: true }]);
  }
});

test("home listing reports use the same identity even on conversion failure", async () => {
  const page = await domainPage(atlas);
  const listing = mergedSkillToListing(page.results[0]);
  const [entry] = entriesFromSearchResults(page, saved);
  const [row] = reportIndexFieldCompleteness([listing]).listings;
  assert.equal(row.reference, entry.id);
  assert.ok(row.preservedStated.includes("listingUrl"));
  const rejected = auditListingRepresentation({
    ...listing,
    tags: ["x".repeat(121)],
  });
  assert.equal(rejected.converted, false);
  assert.equal(rejected.entryId, entry.id);
});

test("detail URLs still coalesce across names and sources, and repo plus path takes precedence", async () => {
  const detail = "https://skills.sh/team/tools/atlas";
  const origin = { repo: "github.com/team/tools", path: "skills/atlas" };
  const page = await domainPage(atlas);
  const listing = page.results[0].listings[0];
  const combined = combineSearchResults({
    found: [
      {
        source: "skills.sh",
        more: false,
        results: [
          listing,
          { ...listing, listingUrl: detail },
          { ...listing, ...origin },
        ],
      },
      {
        source: "mirror",
        more: false,
        results: [
          { ...listing, source: "mirror", name: "Renamed", listingUrl: detail },
        ],
      },
    ],
    skipped: [],
  });
  const entries = entriesFromSearchResults(combined, saved);
  assert.equal(entries.length, 3);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  assert.deepEqual(
    byId.get(`skill:${JSON.stringify(["url", detail])}`).sources.value,
    ["mirror", "skills.sh"],
  );
  assert.equal(
    byId.get(`skill:${JSON.stringify(["repo", origin.repo, origin.path])}`)
      .name,
    "Atlas",
  );
  const [domain] = entriesFromSearchResults(page, saved);
  assert.deepEqual(byId.get(domain.id), domain);
});

test("an oversized home identity is rejected without losing a valid neighbor", async () => {
  const page = await domainPage(atlas);
  const [valid] = page.results;
  const name = "x".repeat(500);
  page.results.push({
    ...valid,
    name,
    listings: [{ ...valid.listings[0], name }],
  });
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const result = await ingestSearchBatch(index, "search", page, saved);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /id.*500/);
  assert.deepEqual(
    index.all().map((entry) => entry.name),
    ["Atlas"],
  );
});
