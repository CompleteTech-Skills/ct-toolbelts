import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
  mergedSkillToListing,
} from "../packages/core/src/index-search-batches.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { auditListingRepresentation } from "../packages/core/src/index-entry-representation-loss.ts";
import { reportIndexFieldCompleteness } from "../packages/core/src/index-field-completeness.ts";
import { buildIndexRefreshStorageLedger } from "../packages/core/src/index-refresh-storage-ledger.ts";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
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

// Older entries and version 1 entry payloads have no inline name evidence.
function versionOneEntry({ identityName, privateHomeDisplay, ...entry }) {
  return entry;
}

function protectedByDisplay(entry, privateHomeDisplay = entry.name) {
  return { ...entry, private: true, privateHomeDisplay };
}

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
      ...(wasPrivate && { privateHomeDisplay: current.name }),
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
      assert.deepEqual(index.all(), [
        oldPrivate
          ? protectedByDisplay(current)
          : { ...current, private: true },
      ]);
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
  assert.deepEqual(index.all(), [protectedByDisplay(named)]);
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
  assert.deepEqual(reopened.get(current.id), protectedByDisplay(current));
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
    assert.deepEqual(reopened.all(), [
      first === oldId
        ? {
            ...versionOneEntry(current),
            private: true,
            privateHomeDisplay: false,
          }
        : protectedByDisplay(current),
    ]);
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
  const page = await domainPage(atlas, { ...quill, name: "x".repeat(500) });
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

test("a connector name cut at a space has one ID for direct saves and private batches", async () => {
  const name = "a".repeat(199);
  const original = name + " End";
  const page = await domainPage({ ...atlas, name: original, installs: 1 });
  const [result] = page.results;
  const [listing] = result.listings;
  assert.equal(listing.name, name + " ");
  assert.deepEqual(checkListing(listing), listing);
  const direct = homeEntry(original);
  assert.equal(
    entryFromListing({ ...listing, sources: [listing.source] }, saved).id,
    direct.id,
  );
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("search", [direct]);
  const batch = await ingestSearchBatch(index, "search", page, {
    ...saved,
    private: true,
  });
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.shareable(), []);
  assert.deepEqual(reopened.all(), batch.entries);
  assert.equal(direct.id, batch.entries[0].id);
  assert.equal(direct.id, `skill:${JSON.stringify(["home", home, original])}`);
});

test("old URL and untrimmed home IDs reconcile with the trimmed name", async () => {
  const [named] = entriesFromSearchResults(await domainPage(atlas), saved);
  const name = " Atlas ";
  for (const id of [oldId, `skill:${JSON.stringify(["home", home, name])}`]) {
    const file = memoryFile();
    const entry = { ...named, name, id, private: true };
    await file.replace(
      JSON.stringify({ version: 1, records: [{ scope: "saved", entry }] }),
    );
    const index = await openLocalIndex(file);
    await index.add("search", [named]);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), []);
    assert.deepEqual(reopened.all(), [protectedByDisplay(named)]);
  }
});

function homeEntry(name) {
  return entryFromListing(
    { name, listingUrl: home, sources: ["skills.sh"] },
    saved,
  );
}

test("a private repeat of a 201-character listing cannot expose its legacy display prefix", async () => {
  const prefix = "x".repeat(200);
  const full = homeEntry(prefix + "x");
  const sibling = homeEntry(prefix + "y");
  assert.equal(full.name, prefix);
  assert.notEqual(full.id, sibling.id);
  const file = memoryFile();
  const legacy = { ...full, id: oldId, description: "Unresolved" };
  await file.replace(
    JSON.stringify({
      version: 1,
      records: [{ scope: "saved", entry: legacy }],
    }),
  );
  const index = await openLocalIndex(file);
  await index.add("unrelated", []);
  const migrated = await openLocalIndex(file);
  await migrated.add("saved", [{ ...full, private: true }, sibling]);
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.shareable(), [sibling]);
  assert.deepEqual(reopened.get(full.id), { ...full, private: true });
  assert.equal(reopened.get(homeEntry(prefix).id), undefined);
  assert.equal(
    reopened.all().find((entry) => entry.description === "Unresolved")?.private,
    true,
  );
});

test("private legacy prefixes protect possible full names across scopes and refresh", async () => {
  for (const name of [
    "x".repeat(201),
    "x".repeat(199) + "🌍",
    "a".repeat(199) + " End",
    "  " + "x".repeat(198) + " suffix",
  ]) {
    const full = homeEntry(name);
    const other = homeEntry("Atlas");
    const old = {
      ...full,
      id: oldId,
      private: true,
      description: "Unresolved",
    };
    const file = memoryFile();
    const index = await openLocalIndex(file);
    await index.add("saved", [old]);
    await index.add("search", [full, other]);
    await index.refresh("saved", []);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), [other]);
    assert.deepEqual(reopened.get(full.id), { ...full, private: true });
  }
});

test("a named version wins across scopes in either file order, including after a write", async () => {
  const named = { ...homeEntry("Atlas"), version: "2" };
  const legacy = {
    ...named,
    id: oldId,
    version: "1",
    description: "Obsolete",
    private: true,
  };
  const records = [
    { scope: "search", entry: named },
    { scope: "saved", entry: legacy },
  ];
  for (const order of [records, records.toReversed()]) {
    const file = memoryFile();
    await file.replace(JSON.stringify({ version: 1, records: order }));
    const index = await openLocalIndex(file);
    const expected = protectedByDisplay(named);
    assert.deepEqual(index.get(named.id), expected);
    await index.add("unrelated", []);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.get(named.id), expected);
    assert.deepEqual(reopened.all(), [expected]);
    assert.deepEqual(reopened.shareable(), []);
    assert.equal(reopened.getOutsideScope("search", named.id), undefined);
    assert.deepEqual(JSON.parse(await file.read()).records, [
      {
        scope: "search",
        entry: versionOneEntry(expected),
        fullHomeName: true,
        privateHomeDisplay: named.name,
      },
    ]);
  }
});

test("adding an old ID cannot evict a named version or erase its privacy", async () => {
  const named = { ...homeEntry("Atlas"), version: "2" };
  const old = {
    ...named,
    version: "1",
    id: oldId,
    private: true,
    description: "Obsolete",
  };
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("search", [named]);
  await index.add("saved", [old]);
  assert.deepEqual((await openLocalIndex(file)).all(), [
    protectedByDisplay(named),
  ]);
});

test("an earlier untrimmed named ID still takes precedence over a URL-only version", async () => {
  const current = { ...versionOneEntry(homeEntry("Atlas ")), version: "2" };
  const named = {
    ...current,
    id: `skill:${JSON.stringify(["home", home, current.name])}`,
  };
  const old = {
    ...current,
    id: oldId,
    version: "1",
    description: "Obsolete",
    private: true,
  };
  const file = memoryFile();
  await file.replace(
    JSON.stringify({
      version: 1,
      records: [
        { scope: "search", entry: named },
        { scope: "saved", entry: old },
      ],
    }),
  );
  const index = await openLocalIndex(file);
  assert.deepEqual(index.all(), [{ ...current, private: true }]);
});

test("a refresh can rebuild an ambiguous prefix without exposing a private listing", async () => {
  const name = "q".repeat(199) + " More";
  const full = homeEntry(name);
  const trimmed = homeEntry(full.name.trim());
  const other = homeEntry("q".repeat(199) + "Z");
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("saved", [{ ...full, id: oldId, private: true }]);
  await index.refresh("saved", [full, trimmed, other]);
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.shareable(), [other]);
  assert.equal(reopened.all().length, 3);
  assert.deepEqual(reopened.get(full.id), { ...full, private: true });
  assert.deepEqual(
    reopened.get(trimmed.id),
    protectedByDisplay(trimmed, full.name),
  );
});

async function fileWithEntries(...entries) {
  const file = memoryFile();
  const records = entries.map((entry) => ({ scope: "search", entry }));
  await file.replace(JSON.stringify({ version: 1, records }));
  return file;
}

for (const format of ["direct", "URL-only"]) {
  test(`a padded skills.sh source keeps its label and shares privacy after a ${format} save`, async () => {
    const source = " skills.sh ";
    const listing = {
      name: "Atlas",
      listingUrl: home,
      sources: ["mirror", source],
    };
    const direct = entryFromListing(listing, saved);
    assert.deepEqual(direct.sources.value, listing.sources);
    const mirror = entryFromListing({ ...listing, sources: ["mirror"] }, saved);
    const file =
      format === "direct"
        ? memoryFile()
        : await fileWithEntries({ ...direct, id: oldId });
    const index = await openLocalIndex(file);
    if (format === "direct") await index.add("search", [direct]);
    const checked = checkListing({ ...listing, source, scores: [] });
    assert.equal(checked.source, "skills.sh");
    const page = combineSearchResults({
      found: [{ source: checked.source, more: false, results: [checked] }],
      skipped: [],
    });
    const { entries } = await ingestSearchBatch(index, "search", page, {
      ...saved,
      private: true,
    });
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), []);
    assert.deepEqual(reopened.all(), [
      {
        ...entries[0],
        sources: { value: [...listing.sources, "skills.sh"], origin: "stated" },
      },
    ]);
    assert.equal(direct.id, entries[0].id);
    await reopened.add("search", [mirror]);
    assert.deepEqual((await openLocalIndex(file)).shareable(), [mirror]);
  });
}

test("temporary matches retain the saved private prefix through refresh and restart", async () => {
  for (const name of [
    "a".repeat(200),
    "b".repeat(199) + "🌍",
    "  " + "c".repeat(198) + " more",
  ]) {
    const named = homeEntry(name);
    const sibling = homeEntry(name + " sibling");
    const old = { ...named, id: oldId, private: true, description: "Saved" };
    const file = await fileWithEntries(old);
    const index = await openLocalIndex(file);
    const temporary = { ...named, mayBeSaved: false, description: "Temporary" };
    const other = homeEntry("Atlas");
    await index.refresh("search", [temporary, other]);
    assert.equal(index.get(named.id).private, true);
    assert.ok(!(await file.read()).includes("Temporary"));
    const reopened = await openLocalIndex(file);
    assert.equal(
      reopened.all().find((entry) => entry.description === "Saved")?.private,
      true,
    );
    await reopened.add("search", [named, sibling]);
    const final = await openLocalIndex(file);
    assert.deepEqual(final.shareable(), [other]);
    assert.deepEqual(
      final.get(named.id),
      name.length === 200
        ? protectedByDisplay(named)
        : { ...named, private: true },
    );
    assert.deepEqual(final.get(sibling.id), { ...sibling, private: true });
  }
});

test("refresh falls back to the prior version only for temporary results", async () => {
  const named = homeEntry("Atlas");
  for (const [savedId, temporaryId] of [
    [oldId, oldId],
    [oldId, named.id],
    [named.id, oldId],
    [named.id, named.id],
  ]) {
    const prior = { ...named, id: oldId, version: "1", description: "Old" };
    const fresh = { ...named, id: savedId, version: "2" };
    const temporary = {
      ...fresh,
      id: temporaryId,
      mayBeSaved: false,
      private: true,
      description: "Temporary",
    };
    for (const entries of [
      [fresh, temporary],
      [temporary, fresh],
      [temporary],
    ]) {
      const file = await fileWithEntries(prior);
      const index = await openLocalIndex(file);
      await index.refresh("search", entries);
      const expected = entries.includes(fresh)
        ? {
            ...(savedId === oldId ? versionOneEntry(named) : named),
            version: "2",
          }
        : { ...versionOneEntry(named), version: "1", description: "Old" };
      if (temporaryId === oldId && expected.identityName)
        expected.privateHomeDisplay = named.name;
      if (temporaryId !== oldId && !expected.identityName)
        expected.privateHomeDisplay = false;
      assert.deepEqual((await openLocalIndex(file)).all(), [
        { ...expected, private: true },
      ]);
      assert.ok(!(await file.read()).includes("Temporary"));
    }
  }
});

test("a temporary alias cannot bring back omitted metadata in a same-version refresh", async () => {
  const named = { ...homeEntry("Atlas"), version: "1" };
  const prior = { ...named, id: oldId, description: "Old" };
  const temporary = {
    ...prior,
    mayBeSaved: false,
    private: true,
    description: "Temporary",
  };
  for (const entries of [
    [named, temporary],
    [temporary, named],
  ]) {
    const file = await fileWithEntries(prior);
    const index = await openLocalIndex(file);
    await index.refresh("search", entries);
    assert.deepEqual((await openLocalIndex(file)).all(), [
      protectedByDisplay(named),
    ]);
  }
});

test("a later add in the same legacy format replaces an incompatible saved version", async () => {
  const named = versionOneEntry(homeEntry("Atlas"));
  for (const id of [
    oldId,
    `skill:${JSON.stringify(["home", home, "Atlas "])}`,
  ]) {
    for (const scope of ["search", "another"]) {
      const old = {
        ...named,
        id,
        version: "1",
        private: true,
        description: "Old",
      };
      const file = await fileWithEntries(old);
      const index = await openLocalIndex(file);
      await index.add(scope, [{ ...named, id, version: "2" }]);
      const expected = { ...named, version: "2", private: true };
      assert.deepEqual(index.all(), [expected]);
      assert.deepEqual(JSON.parse(await file.read()).records, [
        {
          scope,
          entry: expected,
          legacyFormat: id === oldId ? "url" : "untrimmed",
        },
      ]);
      assert.deepEqual((await openLocalIndex(file)).all(), [expected]);
    }
  }
});

test("the storage ledger matches the original scope before and after ID migration", async () => {
  const named = homeEntry("Atlas");
  const old = { ...named, id: oldId };
  const file = await fileWithEntries(old);
  const running = await openLocalIndex(file);
  const scopes = [{ scope: "search", entries: [old] }];
  for (const migrate of [false, true]) {
    if (migrate) await running.add("unrelated", []);
    const before = await file.read();
    const ledger = await buildIndexRefreshStorageLedger({
      running,
      file,
      scopes,
    });
    assert.equal(await file.read(), before);
    assert.deepEqual(ledger.unexpectedLosses, []);
    assert.equal(ledger.publicCounts.total, 1);
    const [row] = ledger.entries;
    assert.equal(row.id, named.id);
    assert.equal(row.status, "matched");
    assert.deepEqual(row.expectedScopes, ["search"]);
    assert.deepEqual(row.recoveredScopes, ["search"]);
  }
});

test("the ledger counts public and private aliases once without exposing either ID or scope", async () => {
  const named = homeEntry("Atlas");
  for (const id of [
    oldId,
    `skill:${JSON.stringify(["home", home, "Atlas "])}`,
  ]) {
    const alias = { ...named, id, name: "Atlas " };
    const privateEntry = { ...named, private: true };
    const other = homeEntry("Quill");
    const scopes = [
      { scope: "shared", entries: [alias, other] },
      { scope: "personal", entries: [privateEntry] },
    ];
    const file = memoryFile();
    const records = scopes.flatMap(({ scope, entries }) =>
      entries.map((entry) => ({ scope, entry })),
    );
    await file.replace(JSON.stringify({ version: 1, records }));
    const running = await openLocalIndex(file);
    for (const replace of [false, true]) {
      if (replace) await running.replaceScopes(scopes);
      assert.deepEqual(running.shareable(), [other]);
      const ledger = await buildIndexRefreshStorageLedger({
        running,
        file,
        scopes,
      });
      assert.equal(ledger.privateCounts.total, 1);
      assert.equal(ledger.privateCounts.matched, 1);
      assert.deepEqual(ledger.unexpectedLosses, []);
      assert.deepEqual(
        ledger.entries.map((row) => row.id),
        [other.id],
      );
      assert.doesNotMatch(JSON.stringify(ledger), /Atlas|personal|shared/);
    }
  }
});

test("the ledger withholds unresolved prefixes and protects full names only for private prefixes", async () => {
  const named = homeEntry("x".repeat(201));
  const alias = { ...named, id: oldId };
  for (const isPrivate of [false, true]) {
    const entries = [{ ...alias, private: isPrivate }, named];
    const file = memoryFile();
    const running = await openLocalIndex(file);
    const scopes = [{ scope: "search", entries }];
    const ledger = await buildIndexRefreshStorageLedger({
      running,
      file,
      scopes,
    });
    assert.deepEqual(ledger.unexpectedLosses, isPrivate ? [] : [named.id]);
    assert.equal(ledger.privateCounts.unexpectedLoss, isPrivate ? 2 : 1);
    await running.replaceScopes(scopes);
    const savedLedger = await buildIndexRefreshStorageLedger({
      running,
      file,
      scopes,
    });
    assert.deepEqual(savedLedger.unexpectedLosses, []);
    assert.deepEqual(
      savedLedger.entries.map((row) => row.id),
      running.shareable().map((entry) => entry.id),
    );
  }
});

test("migrating an unresolved prefix does not give it priority over a later URL-only add", async () => {
  const named = homeEntry("a".repeat(200));
  const old = { ...named, id: oldId, version: "1", private: true };
  const file = await fileWithEntries(old);
  const index = await openLocalIndex(file);
  await index.add("unrelated", []);
  await index.add("search", [{ ...old, version: "2", private: false }]);
  const reopened = await openLocalIndex(file);
  assert.equal(reopened.all().length, 1);
  assert.equal(reopened.all()[0].version, "2");
  await reopened.add("search", [named]);
  assert.deepEqual((await openLocalIndex(file)).shareable(), []);
});

test("the ledger uses surviving scopes for recovery and hides scopes of discarded private aliases", async () => {
  const named = { ...homeEntry("Atlas"), version: "2" };
  const other = homeEntry("Quill");
  for (const isPrivate of [false, true]) {
    const old = { ...named, version: "1", id: oldId, private: isPrivate };
    const file = memoryFile();
    const records = [
      { scope: "original", entry: old },
      { scope: "original", entry: other },
      { scope: "updated", entry: named },
      { scope: "updated", entry: other },
    ];
    await file.replace(JSON.stringify({ version: 1, records }));
    const running = await openLocalIndex(file);
    const ledger = await buildIndexRefreshStorageLedger({ running, file });
    if (isPrivate) {
      assert.equal(ledger.privateCounts.matched, 1);
      assert.doesNotMatch(JSON.stringify(ledger), /Atlas|original|updated/);
    } else {
      assert.deepEqual(
        ledger.entries.find((row) => row.id === named.id).recoveredScopes,
        ["updated"],
      );
    }
  }
});

test("connector batches keep distinct suffixes and protect the original direct save", async () => {
  for (const prefix of ["A".repeat(200), "B".repeat(199) + "🌍"]) {
    const first = { ...atlas, name: prefix + "B" };
    const second = { ...quill, name: prefix + "C" };
    const direct = homeEntry(first.name);
    const sibling = homeEntry(second.name);
    const file = memoryFile();
    const index = await openLocalIndex(file);
    await index.add("direct", [direct]);
    await ingestSearchBatch(index, "search", await domainPage(first), {
      ...saved,
      private: true,
    });
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), []);
    assert.deepEqual(reopened.all(), [{ ...direct, private: true }]);
    const page = await domainPage(second, first, second);
    for (const result of page.results) {
      assert.equal(result.name, direct.name);
      assert.ok(result.name.length <= 200);
    }
    for (const results of [page.results, page.results.toReversed()]) {
      const batch = await ingestSearchBatch(
        reopened,
        "search",
        { ...page, results },
        saved,
      );
      assert.deepEqual(batch.rejected, []);
      assert.deepEqual(batch.entries.map(({ id }) => id).sort(), [
        direct.id,
        sibling.id,
      ]);
    }
    const final = await openLocalIndex(file);
    assert.deepEqual(final.shareable(), [sibling]);
    assert.equal(final.all().length, 2);
  }
});

test("direct and stored skills.sh names use the connector's text cleaning", async () => {
  const name = " At\u0000la\u202es ";
  const canonical = homeEntry("Atlas");
  const direct = homeEntry(name);
  const page = await domainPage({ ...atlas, name });
  assert.equal(direct.id, canonical.id);
  const [listing] = page.results[0].listings;
  const renamed = { ...listing, identityName: "B".repeat(201) };
  assert.deepEqual(checkListing(renamed), listing);
  assert.equal(
    entryFromListing({ ...renamed, sources: ["skills.sh"] }, saved).id,
    canonical.id,
  );
  for (const id of [
    oldId,
    `skill:${JSON.stringify(["home", home, name.trim()])}`,
  ]) {
    const file = await fileWithEntries({ ...direct, id });
    const running = await openLocalIndex(file);
    await ingestSearchBatch(running, "search", page, {
      ...saved,
      private: true,
    });
    assert.deepEqual((await openLocalIndex(file)).all(), [
      { ...canonical, private: true },
    ]);
  }
});

test("a temporary URL-only prefix keeps each matching saved name through restart", async () => {
  for (const name of [
    "L".repeat(199),
    "L".repeat(200),
    "q".repeat(199) + "🌍",
  ]) {
    const full = { ...homeEntry(name), private: true, description: "Saved" };
    const file = memoryFile();
    await (
      await openLocalIndex(file)
    ).add("search", [full, homeEntry("Unrelated")]);
    const index = await openLocalIndex(file);
    await index.refresh("search", [
      {
        ...full,
        id: oldId,
        private: false,
        mayBeSaved: false,
        description: "Temporary",
      },
    ]);
    assert.ok(!(await file.read()).includes("Temporary"));
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.all(), [full]);
    await reopened.add("public", [homeEntry(name)]);
    assert.deepEqual((await openLocalIndex(file)).shareable(), []);
  }
});

test("a temporary prefix keeps unmatched siblings without restoring replaced text", async () => {
  const prefix = "Z".repeat(200);
  const first = homeEntry(prefix + "A");
  const second = homeEntry(prefix + "B");
  const replacement = { ...first, version: "2" };
  const temporary = {
    ...first,
    id: oldId,
    mayBeSaved: false,
    description: "Temporary",
  };
  for (const entries of [
    [replacement, temporary],
    [temporary, replacement],
  ]) {
    const file = await fileWithEntries(
      { ...first, private: true, description: "Old" },
      second,
    );
    await (await openLocalIndex(file)).refresh("search", entries);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.all(), [
      { ...replacement, private: true },
      second,
    ]);
    assert.deepEqual(reopened.shareable(), [second]);
  }
});

test("the ledger distinguishes private and withheld running prefixes without supplied scopes", async () => {
  const prefix = "L".repeat(200);
  const named = homeEntry(prefix);
  const sibling = homeEntry(prefix + " more");
  const other = homeEntry("Visible");
  for (const isPrivate of [true, false]) {
    const file = memoryFile();
    const running = await openLocalIndex(file);
    await running.add("session", [
      { ...named, id: oldId, private: isPrivate, mayBeSaved: false },
    ]);
    assert.deepEqual(running.shareable(), []);
    await (await openLocalIndex(file)).add("outside", [named, sibling, other]);
    const report = await buildIndexRefreshStorageLedger({ running, file });
    assert.equal(report.privateCounts.sessionOnly, 1);
    assert.equal(report.privateCounts.recoveredOnly, isPrivate ? 2 : 0);
    if (isPrivate) {
      assert.deepEqual(
        report.entries.map(({ id }) => id),
        [other.id],
      );
      assert.ok(!JSON.stringify(report).includes(prefix));
      assert.ok(!JSON.stringify(report).includes("outside"));
    } else {
      assert.equal(report.publicCounts.recoveredOnly, 3);
      assert.deepEqual(
        report.entries.find(({ id }) => id === named.id).recoveredScopes,
        ["outside"],
      );
    }
  }
});

test("successive legacy writes keep their format until a named observation wins", async () => {
  const named = homeEntry("Atlas");
  for (const id of [
    oldId,
    `skill:${JSON.stringify(["home", home, " Atlas"])}`,
  ]) {
    const first = {
      ...named,
      id,
      version: "1",
      private: true,
      description: "Old",
    };
    const next = { ...named, id, version: "2" };
    for (const fromFile of [false, true]) {
      const file = fromFile ? await fileWithEntries(first) : memoryFile();
      const running = await openLocalIndex(file);
      if (fromFile) await running.add("unrelated", []);
      else await running.add("search", [first]);
      const index = fromFile ? await openLocalIndex(file) : running;
      await index.add("search", [next]);
      const reopened = await openLocalIndex(file);
      const expected = { ...named, version: "2", private: true };
      assert.deepEqual(reopened.all(), [versionOneEntry(expected)]);
      await reopened.add("search", [{ ...named, version: "2" }]);
      await reopened.add("search", [{ ...first, version: "3" }]);
      assert.deepEqual((await openLocalIndex(file)).all(), [
        protectedByDisplay(expected),
      ]);
    }
  }
});

test("a separate temporary version survives removal of the private legacy scope only in memory", async () => {
  const named = homeEntry("Atlas");
  const durable = { ...named, version: "1", private: true };
  const temporary = {
    ...named,
    version: "2",
    mayBeSaved: false,
    description: "Temporary",
  };
  for (const [savedId, temporaryId] of [
    [oldId, named.id],
    [named.id, oldId],
  ]) {
    const file = await fileWithEntries({ ...durable, id: savedId });
    const index = await openLocalIndex(file);
    await index.add("session", [{ ...temporary, id: temporaryId }]);
    assert.deepEqual((await openLocalIndex(file)).all(), [
      savedId === oldId ? versionOneEntry(durable) : durable,
    ]);
    assert.equal(index.get(named.id).version, "1");
    assert.ok(!(await file.read()).includes("Temporary"));
    await index.refresh("search", []);
    assert.deepEqual(index.all(), [
      temporaryId === oldId
        ? {
            ...versionOneEntry(temporary),
            private: true,
            privateHomeDisplay: false,
          }
        : protectedByDisplay(temporary),
    ]);
    assert.deepEqual(index.shareable(), []);
    assert.deepEqual((await openLocalIndex(file)).all(), []);
  }
});

for (const format of ["URL-only", "named", "mixed"]) {
  test(`a ${format} version round trip clears retired metadata but keeps privacy`, async () => {
    const current = homeEntry("Atlas");
    const named = format === "URL-only" ? versionOneEntry(current) : current;
    const prior = { ...named, id: oldId, version: "1", description: "Stale" };
    const file = await fileWithEntries(prior);
    const index = await openLocalIndex(file);
    await index.add("search", [
      {
        ...named,
        id: format === "named" ? named.id : oldId,
        version: "2",
        private: true,
      },
      { ...named, id: format === "URL-only" ? oldId : named.id, version: "1" },
      {
        ...named,
        id: format === "URL-only" ? oldId : named.id,
        version: "1",
        sourceTags: ["New"],
      },
    ]);
    const expected = [
      {
        ...named,
        version: "1",
        private: true,
        sourceTags: ["New"],
        ...(format === "mixed" && { privateHomeDisplay: named.name }),
      },
    ];
    assert.deepEqual(index.all(), expected);
    assert.deepEqual((await openLocalIndex(file)).all(), expected);
  });
}

test("reading another scope's incompatible URL record cannot retire matching saved metadata", async () => {
  const named = { ...homeEntry("Atlas"), version: "1" };
  const legacy = { ...named, id: oldId };
  const records = [
    { scope: "matching", entry: { ...legacy, description: "Still current" } },
    { scope: "obsolete", entry: { ...legacy, version: "2", private: true } },
    { scope: "named", entry: named },
  ];
  for (const order of [records, records.toReversed()]) {
    const file = memoryFile();
    await file.replace(JSON.stringify({ version: 1, records: order }));
    const index = await openLocalIndex(file);
    await index.add("unrelated", []);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.getOutsideScope("named", named.id), {
      ...versionOneEntry(named),
      description: "Still current",
      private: true,
    });
  }
});

test("recovery respects successive versions within a single stored scope", async () => {
  const named = { ...homeEntry("Atlas"), version: "1" };
  const legacy = { ...named, id: oldId };
  const file = await fileWithEntries(
    { ...legacy, description: "Stale" },
    { ...legacy, version: "2", private: true },
    named,
  );
  const index = await openLocalIndex(file);
  assert.deepEqual(index.all(), [protectedByDisplay(named)]);
});

// Records produced by ingestSearchBatch on main (URL) and the earlier named
// converter. Both trimmed the connector's bounded display before saving it.
function oldBatchEntry(display, named, isPrivate) {
  return {
    id: named ? `skill:${JSON.stringify(["home", home, display])}` : oldId,
    name: display,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["skills.sh"], origin: "stated" },
    private: isPrivate,
    mayBeSaved: true,
  };
}

for (const named of [false, true]) {
  for (const length of [199, 198, 5]) {
    test(`a ${named ? "named" : "URL-only"} batch trimmed to ${length} characters protects both privacy directions`, async () => {
      const display = "x".repeat(length);
      const name = display.padEnd(200) + "End";
      const page = await domainPage({ ...atlas, name });
      assert.equal(page.results[0].name.trim(), display);
      const sibling = homeEntry(display + "Z");
      const full = homeEntry(name);
      for (const wasPrivate of [true, false]) {
        const old = oldBatchEntry(display, named, wasPrivate);
        const file = await fileWithEntries(old);
        await (await openLocalIndex(file)).add("other", [sibling]);
        const index = await openLocalIndex(file);
        await ingestSearchBatch(index, "new", page, {
          ...saved,
          private: !wasPrivate,
        });
        const running = await openLocalIndex(file);
        assert.equal(running.get(full.id).private, true);
        assert.deepEqual(running.shareable(), [sibling]);
        const ledger = await buildIndexRefreshStorageLedger({ running, file });
        assert.deepEqual(
          ledger.entries.map(({ id }) => id),
          [sibling.id],
        );
      }
    });
  }
}

test("an earlier named display is withheld while confirmed names at the display limit stay distinct", async () => {
  for (const prefix of ["x".repeat(200), "x".repeat(199)]) {
    const full = homeEntry(prefix + (prefix.length === 200 ? "B" : "🌍"));
    const file = await fileWithEntries(oldBatchEntry(prefix, true, false));
    const index = await openLocalIndex(file);
    assert.deepEqual(index.shareable(), []);
    await index.add("new", [{ ...full, private: true }]);
    const reopened = await openLocalIndex(file);
    assert.deepEqual(reopened.shareable(), []);
    const confirmed = homeEntry(prefix);
    await ingestSearchBatch(
      reopened,
      "known",
      await domainPage({ ...atlas, name: prefix }),
      saved,
    );
    const running = await openLocalIndex(file);
    assert.deepEqual(running.shareable(), [confirmed]);
    const ledger = await buildIndexRefreshStorageLedger({ running, file });
    assert.deepEqual(
      ledger.entries.map(({ id }) => id),
      [confirmed.id],
    );
  }
});

test("a cached display without a full name cannot create a shareable ID or reset the daily budget", async () => {
  const cacheFile = memoryFile();
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const prefix = "x".repeat(200);
  const name = prefix + "B";
  let now = 0;
  let calls = 0;
  const connector = createSkillsShConnector({
    loadSearch: async () => async () => {
      calls++;
      return [{ ...atlas, name }, quill];
    },
  });
  const search = (source) =>
    createCachedSourceSearch(
      source,
      createSearchCache({ file: cacheFile, now: () => now }),
      { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
    );
  const input = { text: "tools" };
  await search({
    source: connector.source,
    async search(input) {
      const page = await connector.search(input);
      for (const item of page.results) delete item.identityName;
      return page;
    },
  }).search(input);
  for (const isPrivate of [false, true]) {
    const reply = await search(connector).search(input);
    assert.equal(reply.ok, true);
    const page = combineSearchResults({
      found: [{ source: connector.source, ...reply }],
      skipped: [],
    });
    await ingestSearchBatch(index, "search", page, {
      ...saved,
      private: isPrivate,
    });
    assert.equal(index.get(homeEntry(prefix).id), undefined);
    assert.ok(index.get(homeEntry(quill.name).id));
    now += 60_000;
  }
  assert.equal(calls, 2);
  assert.equal((await search(connector).search(input)).kind, "limit-reached");
  const reopened = await openLocalIndex(file);
  assert.equal(reopened.all().length, 2);
  assert.equal(reopened.get(homeEntry(name).id).private, true);
  assert.deepEqual(reopened.shareable(), []);
});

test("a saveable public prefix retains only the matching private names across refresh and restart", async () => {
  const prefix = "b".repeat(200);
  const known = [homeEntry(prefix), homeEntry(prefix + "A")];
  const sibling = homeEntry(prefix + "B");
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("tools", [
    ...known.map((entry) => ({
      ...entry,
      private: true,
      version: "1",
      description: "Retired",
    })),
    sibling,
    homeEntry("Removed"),
  ]);
  const old = oldBatchEntry(prefix, false, false);
  await index.refresh("tools", [old]);
  const refreshed = await openLocalIndex(file);
  assert.ok(!(await file.read()).includes("Retired"));
  assert.equal(refreshed.get(homeEntry("Removed").id), undefined);
  await refreshed.refresh("tools", [old]);
  await refreshed.add("search", [...known, sibling]);
  const running = await openLocalIndex(file);
  for (const entry of known)
    assert.deepEqual(running.get(entry.id), { ...entry, private: true });
  assert.deepEqual(running.shareable(), [sibling]);
  const ledger = await buildIndexRefreshStorageLedger({ running, file });
  assert.deepEqual(
    ledger.entries.map(({ id }) => id),
    [sibling.id],
  );
});

test("the ledger captures private session scopes before storage reads without supplied scopes", async () => {
  const file = memoryFile();
  const running = await openLocalIndex(file);
  const scope = "personal:library";
  const other = homeEntry(quill.name);
  await running.add(scope, [other]);
  await running.add("public", [other]);
  await ingestSearchBatch(running, scope, await domainPage(atlas), {
    private: true,
    mayBeSaved: false,
  });
  const ledger = await buildIndexRefreshStorageLedger({
    running,
    file: {
      async read() {
        const text = await file.read();
        await running.refresh(scope, []);
        return text;
      },
    },
  });
  assert.equal(ledger.privateCounts.sessionOnly, 1);
  assert.deepEqual(ledger.entries[0].recoveredScopes, ["public"]);
  assert.ok(!JSON.stringify(ledger).includes(scope));
});

for (const method of ["refresh", "replaceScope", "replaceScopes"]) {
  test(`${method} hides incompatible temporary metadata until the saved scope goes away`, async () => {
    const file = memoryFile();
    const index = await openLocalIndex(file);
    const first = { ...homeEntry("Atlas"), version: "1" };
    const second = { ...homeEntry("Atlas"), version: "2" };
    const temporary = {
      ...first,
      mayBeSaved: false,
      private: true,
      sourceTags: ["retiredtag"],
      sources: { value: ["temporary"], origin: "stated" },
    };
    await index.add("saved", [first]);
    await index.add("session", [temporary]);
    assert.deepEqual(index.get(first.id).sourceTags, temporary.sourceTags);
    if (method === "replaceScopes")
      await index.replaceScopes([{ scope: "saved", entries: [second] }]);
    else await index[method]("saved", [second]);
    assert.equal(
      searchIndex(index.all(), { text: "retiredtag" }).hits.length,
      0,
    );
    assert.deepEqual(index.get(second.id), { ...second, private: true });
    assert.deepEqual((await openLocalIndex(file)).all(), index.all());
    await index.refresh("saved", []);
    assert.deepEqual(index.all(), [temporary]);
    assert.deepEqual((await openLocalIndex(file)).all(), []);
  });
}

test("the latest temporary version wins across scopes and merges only compatible fields", async () => {
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const entry = { ...homeEntry("Atlas"), mayBeSaved: false };
  await index.add("A", [{ ...entry, version: "1", description: "retired" }]);
  await index.add("B", [
    { ...entry, version: "2", private: true, sourceTags: ["obsolete"] },
  ]);
  const latest = { ...entry, version: "3" };
  await index.add("A", [latest]);
  assert.deepEqual(index.get(entry.id), { ...latest, private: true });
  await index.add("other", [homeEntry("Quill")]);
  await index.add("C", [{ ...latest, description: "current" }]);
  const expected = { ...latest, private: true, description: "current" };
  assert.deepEqual(index.get(entry.id), expected);
  assert.deepEqual(
    index.all().find(({ id }) => id === entry.id),
    expected,
  );
  assert.deepEqual(index.shareable(), [homeEntry("Quill")]);
  assert.deepEqual((await openLocalIndex(file)).all(), [homeEntry("Quill")]);
});

test("the ledger matches a trimmed private display across separate snapshots and supplied scopes", async () => {
  const display = "x".repeat(198);
  const full = homeEntry(display + "  End");
  const publicEntry = homeEntry("Quill");
  const old = oldBatchEntry(display, false, true);
  for (const origin of ["running", "file", "supplied"]) {
    const file = memoryFile();
    const running = await openLocalIndex(file);
    if (origin === "running")
      await running.add("private", [{ ...old, mayBeSaved: false }]);
    if (origin !== "file")
      await (await openLocalIndex(file)).add("shared", [full, publicEntry]);
    else {
      await running.add("shared", [full, publicEntry]);
      await file.replace(await (await fileWithEntries(old)).read());
    }
    const ledger = await buildIndexRefreshStorageLedger({
      running,
      file,
      scopes:
        origin === "supplied"
          ? [{ scope: "private", entries: [old] }]
          : undefined,
    });
    assert.deepEqual(
      ledger.entries.map(({ id }) => id),
      [publicEntry.id],
      origin,
    );
    assert.doesNotMatch(JSON.stringify(ledger), /private"|shared|xxxxx/);
  }
});

test("an earlier named display stays withheld in the ledger when supplied with its original ID", async () => {
  const prefix = "x".repeat(200);
  const old = oldBatchEntry(prefix, true, false);
  const file = await fileWithEntries(old);
  const running = await openLocalIndex(file);
  await running.add("new", [{ ...homeEntry(prefix + "B"), private: true }]);
  const ledger = await buildIndexRefreshStorageLedger({
    running,
    file,
    scopes: [{ scope: "search", entries: [old] }],
  });
  assert.deepEqual(ledger.entries, []);
  assert.equal(ledger.privateCounts.matched, 2);
  assert.equal(ledger.privateCounts.unexpectedLoss, 0);
});

test("a fresh complete name survives a stale cached display in either batch order", async () => {
  for (const name of ["x".repeat(200), "x".repeat(199)]) {
    const [fresh] = (await domainPage({ ...atlas, name })).results;
    const stale = structuredClone(fresh);
    delete stale.listings[0].identityName;
    stale.listings[0].description = "obsolete";
    for (const results of [
      [fresh, stale],
      [stale, fresh],
    ]) {
      const file = memoryFile();
      const index = await openLocalIndex(file);
      const batch = await ingestSearchBatch(
        index,
        "search",
        { results },
        saved,
      );
      assert.equal(batch.rejected.length, 1);
      assert.deepEqual(batch.entries, [homeEntry(name)]);
      assert.deepEqual((await openLocalIndex(file)).shareable(), batch.entries);
    }
  }
});

test("the ledger respects a private full ID replaced by a saveable prefix in another snapshot", async () => {
  const prefix = "z".repeat(200);
  const full = homeEntry(prefix + "A");
  const sibling = homeEntry(prefix + "B");
  const file = memoryFile();
  const running = await openLocalIndex(file);
  await running.add("tools", [{ ...full, private: true }]);
  const outside = memoryFile();
  await (await openLocalIndex(outside)).add("other", [full, sibling]);
  await running.refresh("tools", [oldBatchEntry(prefix, false, false)]);
  assert.equal(running.get(full.id), undefined);
  for (const [index, storage] of [
    [running, outside],
    [await openLocalIndex(outside), file],
  ]) {
    const ledger = await buildIndexRefreshStorageLedger({
      running: index,
      file: storage,
    });
    assert.deepEqual(
      ledger.entries.map(({ id }) => id),
      [sibling.id],
    );
  }
});

test("refresh carries exact restrictions between direct and trimmed batch prefixes", async () => {
  const display = "a".repeat(198);
  const full = homeEntry(display + "  Atlas");
  const sibling = homeEntry(display + "  Quill");
  const file = memoryFile();
  const index = await openLocalIndex(file);
  await index.add("tools", [{ ...full, private: true }]);
  await index.refresh("tools", [{ ...full, id: oldId }]);
  const reopened = await openLocalIndex(file);
  await reopened.refresh("tools", [oldBatchEntry(display, false, false)]);
  await (await openLocalIndex(file)).add("new", [full, sibling]);
  const final = await openLocalIndex(file);
  assert.deepEqual(final.shareable(), [sibling]);
  assert.equal(final.get(full.id).private, true);
});

test("an exact short add cannot erase private URL-only evidence for a later long name", async () => {
  const display = "a".repeat(198);
  const file = await fileWithEntries(oldBatchEntry(display, false, true));
  const index = await openLocalIndex(file);
  await index.add("search", [homeEntry(display)]);
  const full = homeEntry(display + "  Atlas");
  await (await openLocalIndex(file)).add("new", [full]);
  const final = await openLocalIndex(file);
  assert.equal(final.get(full.id).private, true);
  assert.deepEqual(final.shareable(), []);
});

for (const mayBeSaved of [false, true]) {
  test(`refresh preserves private displays across a ${mayBeSaved ? "saved" : "temporary"} change in trailing whitespace`, async () => {
    for (const display of ["a".repeat(199), "b".repeat(198), "Atlas"]) {
      const full = homeEntry(display.padEnd(200) + "End");
      const direct = { ...full, id: oldId };
      const batch = oldBatchEntry(display, false, false);
      for (const [old, next] of [
        [direct, batch],
        [batch, direct],
      ]) {
        const file = await fileWithEntries({
          ...old,
          private: true,
          description: "Saved",
        });
        const index = await openLocalIndex(file);
        await index.refresh("search", [
          { ...next, mayBeSaved, description: "New" },
        ]);
        const reopened = await openLocalIndex(file);
        assert.deepEqual(
          reopened.all().map((entry) => entry.description),
          [mayBeSaved ? "New" : "Saved"],
        );
        const other = homeEntry(display + "Z");
        await reopened.add("public", [full, other]);
        const final = await openLocalIndex(file);
        assert.equal(final.get(full.id).private, true);
        assert.deepEqual(final.shareable(), [other]);
      }
    }
  });
}

test("cache hits discard only unconfirmed skills.sh displays before revalidation or direct conversion", async () => {
  const cacheFile = memoryFile();
  const names = [
    "x".repeat(200) + "B",
    "y".repeat(199) + "🌍",
    "Atlas".padEnd(200) + "End",
  ];
  const page = await domainPage(
    ...names.map((name) => ({ ...atlas, name })),
    quill,
  );
  const old = page.results.map(
    ({ listings: [{ identityName, ...row }] }) => row,
  );
  const fresh = (await domainPage({ ...atlas, name: "n".repeat(200) }))
    .results[0].listings[0];
  const { identityName, ...bounded } = fresh;
  const valid = [
    old.find((row) => row.name === quill.name),
    fresh,
    { ...bounded, listingUrl: home + "org/repo/item" },
    {
      ...bounded,
      repo: "github.com/example/tools",
      path: "item",
    },
  ];
  const input = { text: "tools", limit: 10, page: 1 };
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const cache = () => createSearchCache({ file: cacheFile, now: () => 1 });
  await cache().search("skills.sh", input, policy, async () => ({
    ok: true,
    more: true,
    dropped: 0,
    results: [...old, ...valid.slice(1)],
  }));
  const source = {
    source: "skills.sh",
    search: async () => assert.fail("unexpected fetch"),
  };
  const search = createCachedSourceSearch(source, cache(), policy);
  const hit = await search.search(input);
  assert.deepEqual(hit.results, valid);
  assert.equal(hit.more, true);
  assert.equal(
    (await search.search({ ...input, text: "other" })).kind,
    "limit-reached",
  );
  const file = memoryFile();
  const index = await openLocalIndex(file);
  const checked = hit.results.map(checkListing);
  await ingestSearchBatch(
    index,
    "batch",
    combineSearchResults({
      found: [{ source: source.source, ...hit, results: checked }],
      skipped: [],
    }),
    saved,
  );
  await index.add(
    "direct",
    hit.results.map((row) =>
      entryFromListing({ ...row, sources: [row.source] }, saved),
    ),
  );
  await ingestSearchBatch(index, "private", page, { ...saved, private: true });
  assert.deepEqual(
    (await openLocalIndex(file))
      .shareable()
      .map((entry) => entry.id)
      .sort(),
    valid
      .slice(1)
      .map(
        (row) => entryFromListing({ ...row, sources: [row.source] }, saved).id,
      )
      .sort(),
  );
});

test("rechecking a legacy connector display cannot certify it as a complete name", async () => {
  for (const name of [
    "x".repeat(200),
    "y".repeat(199),
    "Atlas".padEnd(200) + "End",
  ]) {
    const [fresh] = (await domainPage({ ...atlas, name })).results[0].listings;
    assert.equal(fresh.identityName, name);
    assert.deepEqual(checkListing(fresh), fresh);
    const { identityName, ...stale } = fresh;
    assert.equal(checkListing(stale), null);
    if (name.length > 200)
      assert.deepEqual(checkListing({ ...stale, name }), fresh);
  }
});

test("direct conversion rejects a connector display without evidence but accepts the raw name", async () => {
  for (const name of [
    "x".repeat(200),
    "y".repeat(199),
    "Atlas".padEnd(200) + "End",
  ]) {
    const [fresh] = (await domainPage({ ...atlas, name })).results[0].listings;
    const { identityName, ...stale } = fresh;
    const direct = (row) =>
      entryFromListing({ ...row, sources: [row.source] }, saved);
    assert.throws(() => direct(stale), /display prefix/);
    assert.equal(direct(fresh).id, homeEntry(name).id);
  }
});

test("a private old batch protects later long names without changing a confirmed short ID", async () => {
  const long = { ...atlas, name: atlas.name.padEnd(200) + "End" };
  for (const named of [false, true]) {
    for (const scope of ["search", "other"]) {
      const file = await fileWithEntries(
        oldBatchEntry(atlas.name, named, true),
      );
      const index = await openLocalIndex(file);
      const {
        entries: [short],
      } = await ingestSearchBatch(index, scope, await domainPage(atlas), saved);
      assert.equal(index.get(short.id).private, true);
      const reopened = await openLocalIndex(file);
      const {
        entries: [full],
      } = await ingestSearchBatch(
        reopened,
        "new",
        await domainPage(long),
        saved,
      );
      const running = await openLocalIndex(file);
      assert.deepEqual(running.get(short.id), protectedByDisplay(short));
      assert.deepEqual(running.get(full.id), { ...full, private: true });
      assert.deepEqual(running.shareable(), []);
      const ledger = await buildIndexRefreshStorageLedger({ running, file });
      assert.deepEqual(ledger.entries, []);
      assert.equal(ledger.privateCounts.unexpectedLoss, 0);
    }
  }
});

test("the ledger protects private display evidence even when only a confirmed short ID survives", async () => {
  const file = await fileWithEntries(oldBatchEntry(atlas.name, false, true));
  await (await openLocalIndex(file)).add("search", [homeEntry(atlas.name)]);
  const [record] = JSON.parse(await file.read()).records;
  assert.equal(record.fullHomeName, true);
  const outside = memoryFile();
  const long = homeEntry(atlas.name.padEnd(200) + "End");
  await (
    await openLocalIndex(outside)
  ).add("shared", [long, homeEntry("Quill")]);
  for (const [runningFile, storage] of [
    [file, outside],
    [outside, file],
  ]) {
    const ledger = await buildIndexRefreshStorageLedger({
      running: await openLocalIndex(runningFile),
      file: storage,
    });
    assert.doesNotMatch(JSON.stringify(ledger), /Atlas|shared/);
    assert.equal(ledger.publicCounts.total, 1);
    assert.equal(ledger.privateCounts.total, 2);
  }
});

test("a public old display inherits privacy only for the exact name in either page order", async () => {
  const long = { ...atlas, name: atlas.name.padEnd(200) + "End" };
  const pages = [
    [atlas, true],
    [long, false],
  ];
  for (const order of [pages, pages.toReversed()]) {
    for (const named of [false, true]) {
      const file = await fileWithEntries(
        oldBatchEntry(atlas.name, named, false),
      );
      for (const [item, isPrivate] of order) {
        const index = await openLocalIndex(file);
        await ingestSearchBatch(
          index,
          isPrivate ? "short" : "long",
          await domainPage(item),
          { ...saved, private: isPrivate },
        );
      }
      const running = await openLocalIndex(file);
      assert.equal(running.get(homeEntry(atlas.name).id).private, true);
      const full = homeEntry(long.name);
      assert.deepEqual(
        running.shareable().map((item) => item.id),
        [full.id],
      );
      const ledger = await buildIndexRefreshStorageLedger({ running, file });
      assert.deepEqual(
        ledger.entries.map((item) => item.id),
        [full.id],
      );
    }
  }
});

test("the ledger matches confirmed names at both display boundaries for reader and writer views", async () => {
  const file = memoryFile();
  const writer = await openLocalIndex(file);
  const names = ["x".repeat(199), "y".repeat(200)];
  await ingestSearchBatch(
    writer,
    "saved",
    await domainPage(...names.map((name) => ({ ...atlas, name }))),
    saved,
  );
  const reader = (await createIndexReader(file)).snapshot();
  const expected = await buildIndexRefreshStorageLedger({
    running: writer,
    file,
  });
  assert.equal(expected.publicCounts.matched, 2);
  assert.equal(expected.privateCounts.total, 0);
  for (const running of [reader, { all: reader.all }]) {
    assert.deepEqual(running.all(), writer.all());
    assert.deepEqual(
      await buildIndexRefreshStorageLedger({ running, file }),
      expected,
    );
  }
});

test("a reader distinguishes withheld public displays from private prefixes", async () => {
  const file = await fileWithEntries(oldBatchEntry(atlas.name, false, false));
  const writer = await openLocalIndex(file);
  const long = homeEntry(atlas.name.padEnd(200) + "End");
  const reader = await createIndexReader(file);
  await writer.add("short", [{ ...homeEntry(atlas.name), private: true }]);
  await writer.add("long", [long]);
  assert.equal((await reader.refresh()).published, true);
  const expected = await buildIndexRefreshStorageLedger({
    running: writer,
    file,
  });
  assert.deepEqual(
    expected.entries.map((row) => row.id),
    [long.id],
  );
  assert.deepEqual(
    await buildIndexRefreshStorageLedger({ running: reader.snapshot(), file }),
    expected,
  );
});

test("refreshing a private display with the exact confirmed name protects a later long name", async () => {
  for (const length of [199, 200]) {
    const display = "x".repeat(length);
    const file = await fileWithEntries(oldBatchEntry(display, false, true));
    const short = homeEntry(display);
    const long = homeEntry(display.padEnd(200) + "End");
    await (await openLocalIndex(file)).refresh("search", [short]);
    await (await openLocalIndex(file)).add("next", [long]);
    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(short.id).private, true);
    assert.equal(reopened.get(long.id).private, true);
    assert.deepEqual(reopened.shareable(), []);
  }
});

for (const privateDisplay of [false, true]) {
  test(`a session merging with a concurrent save keeps ${privateDisplay ? "display" : "exact"} privacy after restart`, async () => {
    const file = memoryFile();
    const session = await openLocalIndex(file);
    const other = await openLocalIndex(file);
    const short = homeEntry(atlas.name);
    const old = oldBatchEntry(atlas.name, false, privateDisplay);
    const temporary = privateDisplay ? old : short;
    const durable = privateDisplay ? short : old;
    await session.add("search", [
      {
        ...temporary,
        private: true,
        mayBeSaved: false,
        description: "Temporary",
      },
    ]);
    await other.add("search", [durable]);
    await session.add("unrelated", []);
    assert.ok(!(await file.read()).includes("Temporary"));
    const long = homeEntry(atlas.name.padEnd(200) + "End");
    await (await openLocalIndex(file)).add("new", [long, short]);
    const final = await openLocalIndex(file);
    assert.equal(final.get(short.id).private, true);
    assert.deepEqual(final.shareable(), privateDisplay ? [] : [long]);
  });
}

test("a replacement keeps the specific private display that preceded it", async () => {
  const prefix = "x".repeat(199);
  const spaced = homeEntry(prefix + " End");
  const emoji = homeEntry(prefix + "🌍");
  const direct = { ...spaced, id: oldId };
  const batch = oldBatchEntry(prefix, false, false);
  for (const [original, replacement, visible] of [
    [direct, batch, [emoji]],
    [direct, homeEntry(prefix), [emoji]],
    [batch, direct, []],
  ]) {
    const file = await fileWithEntries({ ...original, private: true });
    await (await openLocalIndex(file)).refresh("search", [replacement]);
    const outside = memoryFile();
    await (await openLocalIndex(outside)).add("other", [spaced, emoji]);
    const running = await openLocalIndex(file);
    const report = await buildIndexRefreshStorageLedger({
      running,
      file: outside,
    });
    assert.deepEqual(
      report.entries.map((row) => row.id),
      visible.map((row) => row.id),
    );
    await running.add("search", [spaced, emoji]);
    assert.deepEqual((await openLocalIndex(file)).shareable(), visible);
  }
});

test("a change from a trimmed prefix to a padded one preserves exact restrictions", async () => {
  const prefix = "x".repeat(199);
  const full = homeEntry(prefix + "🌍");
  const sibling = homeEntry(prefix + " End");
  const file = memoryFile();
  await (
    await openLocalIndex(file)
  ).add("search", [{ ...full, private: true }]);
  await (
    await openLocalIndex(file)
  ).refresh("search", [oldBatchEntry(prefix, false, false)]);
  await (
    await openLocalIndex(file)
  ).refresh("search", [{ ...sibling, id: oldId }]);
  await (await openLocalIndex(file)).add("public", [full, sibling]);
  assert.deepEqual((await openLocalIndex(file)).shareable(), [sibling]);
});

test("a trimmed short name cannot certify a display cut at a space", async () => {
  const prefix = "x".repeat(199);
  const [result] = (await domainPage({ ...atlas, name: prefix + " End" }))
    .results;
  const row = { ...result.listings[0], identityName: prefix };
  assert.equal(checkListing(row), null);
  assert.throws(
    () => entryFromListing({ ...row, sources: [row.source] }, saved),
    /display prefix/,
  );
  assert.deepEqual(
    entriesFromSearchResults(
      { results: [{ ...result, listings: [row] }] },
      saved,
    ),
    [],
  );
});

test("a refreshed private display keeps its leading padding for later connector results", async () => {
  for (const padding of ["  ", "\u2002\u2002", " \u200e"]) {
    const short = "a".repeat(198);
    const original = padding + short + " more";
    const old = oldBatchEntry(padding + short, false, true);
    const file = await fileWithEntries(old);
    const page = await domainPage({ ...atlas, name: short });
    const [confirmed] = entriesFromSearchResults(page, saved);
    await (await openLocalIndex(file)).refresh("search", [confirmed]);
    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(confirmed.id).private, true);
    await ingestSearchBatch(
      reopened,
      "new",
      await domainPage({ ...atlas, name: original }, quill),
      saved,
    );
    const final = await openLocalIndex(file);
    assert.equal(final.get(homeEntry(original).id).private, true);
    assert.deepEqual(final.shareable(), [homeEntry("Quill")]);
  }
});

for (const method of ["add", "refresh", "replaceScope", "replaceScopes"]) {
  test(`${method} handles earlier named batch entries like version 1 recovery`, async () => {
    for (const [display, suffix] of [
      ["z".repeat(200), "B"],
      ["y".repeat(199), "🌍"],
      ["x".repeat(198), "  End"],
      ["Atlas", " ".repeat(195) + "End"],
    ]) {
      const old = oldBatchEntry(display, true, true);
      const file = memoryFile();
      const index = await openLocalIndex(file);
      if (method === "replaceScopes")
        await index.replaceScopes([{ scope: "search", entries: [old] }]);
      else await index[method]("search", [old]);
      const fromFile = await openLocalIndex(await fileWithEntries(old));
      assert.deepEqual(index.all(), fromFile.all());
      const page = await domainPage({ ...atlas, name: display + suffix });
      const reopened = await openLocalIndex(file);
      const {
        entries: [full],
      } = await ingestSearchBatch(reopened, "public", page, saved);
      await ingestSearchBatch(fromFile, "public", page, saved);
      const final = await openLocalIndex(file);
      assert.deepEqual(final.all(), fromFile.all());
      assert.equal(final.get(full.id).private, true);
      assert.deepEqual(final.shareable(), []);
    }
  });
}

test("confirmed names survive copying and stay distinct from private old batch entries", async () => {
  for (const display of ["A".repeat(199), "B".repeat(200), "Atlas"]) {
    const full = homeEntry(display.padEnd(200) + "End");
    const confirmed = homeEntry(display);
    const old = oldBatchEntry(display, true, true);
    for (const pair of [
      [confirmed, old],
      [old, confirmed],
    ]) {
      const file = memoryFile();
      const index = await openLocalIndex(file);
      await index.add("search", structuredClone(pair));
      await (await openLocalIndex(file)).add("new", [full]);
      const final = await openLocalIndex(file);
      assert.equal(final.get(confirmed.id).private, true);
      assert.equal(final.get(full.id).private, true);
      assert.deepEqual(final.shareable(), []);
    }
  }
});

for (const source of ["supplied", "all"]) {
  test(`the ledger redacts aliases of a private ${source} display despite a confirmed ID elsewhere`, async () => {
    for (const display of ["z".repeat(200), "z".repeat(199), "Atlas"]) {
      const file = memoryFile();
      const writer = await openLocalIndex(file);
      const exact = homeEntry(display);
      const full = homeEntry(display.padEnd(200) + "End");
      const other = homeEntry("Quill");
      await writer.add("shared", [full, other]);
      await writer.add("exact", [exact]);
      for (const confirmed of [false, true]) {
        const entry = confirmed
          ? { ...exact, private: true }
          : oldBatchEntry(display, true, true);
        const report = await buildIndexRefreshStorageLedger({
          running: source === "all" ? { all: () => [entry] } : writer,
          file,
          scopes:
            source === "supplied"
              ? [{ scope: "personal", entries: [entry] }]
              : undefined,
        });
        assert.equal(report.privateCounts.unexpectedLoss, 0);
        assert.equal(
          report.privateCounts.matched,
          source === "all" || confirmed ? 1 : 2,
        );
        assert.equal(report.privateCounts.total, confirmed ? 1 : 2);
        assert.deepEqual(
          report.entries.map(({ id }) => id).sort(),
          (confirmed ? [full.id, other.id] : [other.id]).sort(),
        );
        assert.deepEqual(
          report.entries.find(({ id }) => id === other.id).recoveredScopes,
          confirmed ? ["shared"] : [],
        );
        if (!confirmed)
          assert.doesNotMatch(
            JSON.stringify(report),
            /shared|personal|zzzzz|Atlas/,
          );
      }
    }
  });
}

test("cleaning an older complete key retains confirmation and its format priority across writes", async () => {
  for (const length of [199, 200, 198]) {
    const name = "x".repeat(length);
    const raw = "   " + name;
    const old = {
      ...oldBatchEntry(raw, true, false),
      name: raw.slice(0, 200),
      version: "1",
    };
    const id = homeEntry(name).id;
    const file = await fileWithEntries(old);
    const index = await openLocalIndex(file);
    assert.equal(index.get(id).version, "1");
    await index.add("other", [homeEntry("Quill")]);
    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(id)?.version, "1");
    const sibling = homeEntry(name.padEnd(200) + "End");
    await reopened.add("other", [sibling]);
    await reopened.add("search", [{ ...old, version: "2" }]);
    const final = await openLocalIndex(file);
    assert.equal(final.get(id)?.version, "2");
    assert.equal(final.shareable().length, 3);
    const ledger = await buildIndexRefreshStorageLedger({
      running: final,
      file,
    });
    assert.equal(ledger.publicCounts.matched, 3);
    assert.equal(ledger.privateCounts.total, 0);
  }
});

for (const method of ["add", "refresh", "replaceScopes"]) {
  test(`a temporary result suppressed by a saved copy during ${method} keeps other scopes intact`, async () => {
    const file = memoryFile();
    const index = await openLocalIndex(file);
    const durable = { ...homeEntry("Atlas"), version: "1" };
    const temporary = { ...durable, mayBeSaved: false, description: "matches" };
    const ignored = {
      ...temporary,
      version: "2",
      private: true,
      description: "discarded",
    };
    await index.add("A", [durable]);
    await index.add("B", [temporary]);
    if (method === "replaceScopes")
      await index.replaceScopes([{ scope: "A", entries: [ignored, durable] }]);
    else await index[method]("A", [ignored]);
    assert.deepEqual(index.get(durable.id), {
      ...durable,
      private: true,
      description: "matches",
    });
    assert.deepEqual((await openLocalIndex(file)).all(), [
      { ...durable, private: true },
    ]);
    assert.doesNotMatch(await file.read(), /matches|discarded/);
    await index.refresh("A", []);
    assert.deepEqual(index.all(), [{ ...temporary, private: true }]);
    assert.deepEqual(index.shareable(), []);
    assert.deepEqual((await openLocalIndex(file)).all(), []);
  });
}

test("a private padded display survives a replacement by the same cleaned legacy prefix", async () => {
  const name = "p".repeat(199);
  const file = await fileWithEntries(oldBatchEntry(" " + name, false, true));
  const index = await openLocalIndex(file);
  await index.refresh("search", [oldBatchEntry(name, true, false)]);
  const full = homeEntry(name + "Z");
  await (await openLocalIndex(file)).add("other", [full]);
  assert.equal((await openLocalIndex(file)).get(full.id).private, true);
});

test("one confirmed name can retain two differently padded private displays", async () => {
  const name = "p".repeat(197);
  const first = oldBatchEntry("  " + name + " ", false, true);
  const second = oldBatchEntry(" " + name + "  ", false, true);
  const full = [homeEntry(name + " End"), homeEntry(name + "  End")];
  const other = homeEntry(name + "🌍");
  for (const order of [
    [first, second],
    [second, first],
  ]) {
    const file = await fileWithEntries(...order);
    await (await openLocalIndex(file)).refresh("search", [homeEntry(name)]);
    const outside = memoryFile();
    await (await openLocalIndex(outside)).add("shared", [...full, other]);
    const running = await openLocalIndex(file);
    const ledger = await buildIndexRefreshStorageLedger({
      running,
      file: outside,
    });
    assert.deepEqual(
      ledger.entries.map(({ id }) => id),
      [other.id],
    );
    await running.add("new", [...full, other]);
    assert.deepEqual((await openLocalIndex(file)).shareable(), [other]);
  }
});

test("a refreshed exact restriction survives a change in leading padding", async () => {
  const name = "u".repeat(199);
  const full = homeEntry(name + "B");
  const sibling = homeEntry(name + "C");
  const file = memoryFile();
  await (
    await openLocalIndex(file)
  ).add("search", [{ ...full, private: true }]);
  for (const display of [" " + name, name]) {
    const index = await openLocalIndex(file);
    await index.refresh("search", [oldBatchEntry(display, false, false)]);
  }
  await (await openLocalIndex(file)).add("new", [full, sibling]);
  assert.deepEqual((await openLocalIndex(file)).shareable(), [sibling]);
});

test("the ledger preserves display privacy in an all-only snapshot of a confirmed replacement", async () => {
  const name = "p".repeat(198);
  const file = await fileWithEntries(oldBatchEntry("  " + name, false, true));
  await (await openLocalIndex(file)).refresh("search", [homeEntry(name)]);
  const reader = (await createIndexReader(file)).snapshot();
  const outside = memoryFile();
  const other = homeEntry("Quill");
  await (
    await openLocalIndex(outside)
  ).add("shared", [homeEntry(name + " more"), other]);
  const report = await buildIndexRefreshStorageLedger({
    running: { all: reader.all },
    file: outside,
  });
  assert.deepEqual(
    report.entries.map(({ id }) => id),
    [other.id],
  );
  assert.deepEqual(report.entries[0].recoveredScopes, []);
});
