import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { locateQueryPage } from "../packages/core/src/query-page-locator.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
  };
}

function makeIndexSnapshot(entries) {
  return {
    all: () => entries.map((entry) => structuredClone(entry)),
  };
}

test("validates index, query, target reference, and limit without side effects", () => {
  let calls = 0;
  const counted = {
    all() {
      calls += 1;
      return [];
    },
  };

  assert.throws(() => locateQueryPage(null, { text: "alpha" }, "a"), TypeError);
  assert.throws(() => locateQueryPage({}, { text: "alpha" }, "a"), TypeError);
  assert.throws(() => locateQueryPage(counted, null, "a"), TypeError);
  assert.throws(() => locateQueryPage(counted, [], "a"), TypeError);
  assert.throws(
    () => locateQueryPage(counted, { text: "alpha" }, 42),
    TypeError,
  );
  assert.throws(
    () => locateQueryPage(counted, { text: "alpha", limit: 0 }, "a"),
    RangeError,
  );
  assert.throws(
    () => locateQueryPage(counted, { text: "alpha", limit: 51 }, "a"),
    RangeError,
  );
  assert.equal(calls, 0);

  assert.throws(() => locateQueryPage(counted, {}, "a"), TypeError);
  assert.throws(
    () => locateQueryPage(counted, { text: "   " }, "a"),
    TypeError,
  );
});

for (const pagination of [{ limit: null }, { offset: -1 }]) {
  test(`rejects ${JSON.stringify(pagination)} before reading the index`, () => {
    let reads = 0;
    const index = {
      all() {
        reads += 1;
        return [makeEntry({ id: "abc", name: "Deploy" })];
      },
    };

    assert.throws(
      () => locateQueryPage(index, { text: "deploy", ...pagination }, "abc"),
      RangeError,
    );
    assert.equal(reads, 0);
  });
}

test("searches from the first page even with a valid nonzero offset", () => {
  const index = makeIndexSnapshot([
    makeEntry({ id: "a", name: "Deploy" }),
    makeEntry({ id: "b", name: "Deploy" }),
  ]);
  const query = Object.freeze({ text: "deploy", limit: 1, offset: 1 });

  const located = locateQueryPage(index, query, "a");
  assert.equal(located.status, "found");
  assert.equal(located.offset, 0);
  assert.equal(located.rank, 1);
  assert.equal(located.totalPages, 2);
});

test("locates exact raw reference among duplicate names across pages", () => {
  const entries = [
    makeEntry({
      id: "belt:dup-1",
      name: "Shared Tool",
      description: "Deploy helper.",
      category: marked("automation"),
    }),
    makeEntry({
      id: "belt:dup-2",
      name: "Shared Tool",
      description: "Deploy helper.",
      category: marked("automation"),
    }),
    makeEntry({
      id: "belt:dup-3",
      name: "Shared Tool",
      description: "Deploy helper.",
      category: marked("automation"),
    }),
    makeEntry({
      id: "belt:dup-4",
      name: "Shared Tool",
      description: "Deploy helper.",
      category: marked("automation"),
    }),
  ];
  const snapshot = makeIndexSnapshot(entries);
  const query = { text: "shared deploy", limit: 2 };
  const baseline = startAgentQuery(snapshot, query);
  const pageTwo = baseline.nextPage();
  assert.ok(pageTwo !== undefined);

  const located = locateQueryPage(snapshot, query, "belt:dup-3");
  assert.equal(located.status, "found");
  assert.equal(located.ref, "belt:dup-3");
  assert.equal(located.pageNumber, 2);
  assert.equal(located.totalPages, 2);
  assert.equal(located.row, 1);
  assert.equal(located.rank, 3);
  assert.equal(located.offset, 2);
  assert.equal(located.total, 4);
  assert.equal(located.pageSize, 2);
  assert.equal(located.hiddenTotal, 0);
  assert.deepEqual(located.page.refs, pageTwo.refs);
  assert.equal(located.page.text, pageTwo.text);
  assert.ok(Object.isFrozen(located));
});

test("matches raw references literally even when they resemble printed JSON", () => {
  const jsonLikeId = '"belt:quoted"';
  const plainId = "belt:plain";
  const entries = [
    makeEntry({
      id: jsonLikeId,
      name: "Quoted Entry",
      description: "Search target alpha.",
      category: marked("automation"),
    }),
    makeEntry({
      id: plainId,
      name: JSON.stringify(jsonLikeId),
      description: "Search target alpha.",
      category: marked("automation"),
    }),
  ];
  const snapshot = makeIndexSnapshot(entries);
  const query = { text: "alpha", limit: 1 };

  const foundRaw = locateQueryPage(snapshot, query, jsonLikeId);
  assert.equal(foundRaw.status, "found");
  assert.equal(foundRaw.ref, jsonLikeId);
  assert.equal(foundRaw.row, 1);
  assert.deepEqual(foundRaw.page.refs, [jsonLikeId]);

  const encodedForm = JSON.stringify(jsonLikeId);
  const absentEncoded = locateQueryPage(snapshot, query, encodedForm);
  assert.equal(absentEncoded.status, "not-found");
  assert.equal(absentEncoded.ref, encodedForm);
  assert.equal(absentEncoded.total, 2);
  assert.equal(absentEncoded.totalPages, 2);

  const plainEncoded = JSON.stringify(plainId);
  const absentPlainEncoded = locateQueryPage(snapshot, query, plainEncoded);
  assert.equal(absentPlainEncoded.status, "not-found");
  assert.equal(absentPlainEncoded.ref, plainEncoded);
});

test("locates a result on a last partial page and reports exact bounds", () => {
  const entries = [1, 2, 3, 4, 5].map((num) =>
    makeEntry({
      id: `skill:item-${num}`,
      name: `Archive Item ${num}`,
      description: "Archive helper.",
      category: marked("documents-and-files"),
    }),
  );
  const snapshot = makeIndexSnapshot(entries);
  const query = { text: "archive", limit: 2 };

  const located = locateQueryPage(snapshot, query, "skill:item-5");
  assert.equal(located.status, "found");
  assert.equal(located.pageNumber, 3);
  assert.equal(located.totalPages, 3);
  assert.equal(located.row, 1);
  assert.equal(located.rank, 5);
  assert.equal(located.offset, 4);
  assert.equal(located.total, 5);
  assert.equal(located.page.count, 1);
  assert.equal(located.page.hasMore, false);
  assert.equal(located.page.nextOffset, undefined);
  assert.deepEqual(located.page.refs, ["skill:item-5"]);
  assert.match(
    located.page.text,
    /^Results 5-5 of 5 \(end of results\)\n- "skill:item-5" \| Archive Item 5/,
  );
});

test("reports explicit absence for a filtered-out hit with hiddenTotal", () => {
  const entries = [
    makeEntry({
      id: "skill:visible",
      name: "Deploy Visible",
      category: marked("automation"),
    }),
    makeEntry({
      id: "skill:hidden",
      name: "Deploy Hidden",
      category: marked("testing-and-quality"),
    }),
  ];
  const snapshot = makeIndexSnapshot(entries);
  const query = {
    text: "deploy",
    filters: { category: "automation" },
    limit: 5,
  };

  const absent = locateQueryPage(snapshot, query, "skill:hidden");
  assert.equal(absent.status, "not-found");
  assert.equal(absent.ref, "skill:hidden");
  assert.equal(absent.total, 1);
  assert.equal(absent.totalPages, 1);
  assert.equal(absent.pageSize, 5);
  assert.equal(absent.hiddenTotal, 1);
  assert.ok(Object.isFrozen(absent));
});

test("uses a fixed snapshot and ignores subsequent refreshes to the underlying index", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:one",
      name: "Check One",
      category: marked("testing-and-quality"),
    }),
    makeEntry({
      id: "belt:two",
      name: "Check Two",
      category: marked("testing-and-quality"),
    }),
    makeEntry({
      id: "belt:three",
      name: "Check Three",
      category: marked("testing-and-quality"),
    }),
  ]);

  const query = { text: "check", limit: 1 };
  const fixedSnapshot = index.all().map((entry) => structuredClone(entry));
  const callerSession = startAgentQuery({ all: () => fixedSnapshot }, query);
  assert.deepEqual(callerSession.firstPage.refs, ["belt:one"]);

  // Refresh the underlying index after the snapshot was taken.
  await index.add("saved", [
    makeEntry({
      id: "belt:new-top",
      name: "Check Check New Top",
      category: marked("testing-and-quality"),
    }),
  ]);

  const locatedOld = locateQueryPage(
    { all: () => fixedSnapshot },
    query,
    "belt:two",
  );
  assert.equal(locatedOld.status, "found");
  assert.equal(locatedOld.pageNumber, 3);
  assert.equal(locatedOld.total, 3);

  const absentNew = locateQueryPage(
    { all: () => fixedSnapshot },
    query,
    "belt:new-top",
  );
  assert.equal(absentNew.status, "not-found");
  assert.equal(absentNew.total, 3);

  // Caller's ongoing next-page sequence is undisturbed.
  const second = callerSession.nextPage();
  assert.ok(second !== undefined);
  assert.deepEqual(second.refs, ["belt:three"]);
  const third = callerSession.nextPage();
  assert.ok(third !== undefined);
  assert.deepEqual(third.refs, ["belt:two"]);
  assert.equal(callerSession.nextPage(), undefined);
});

test("handles empty result set and empty target reference without looping", () => {
  const entries = [
    makeEntry({
      id: "skill:only",
      name: "Unrelated Name",
      category: marked("automation"),
    }),
  ];
  let reads = 0;
  const snapshot = {
    all() {
      reads += 1;
      return entries;
    },
  };

  const emptyResults = locateQueryPage(
    snapshot,
    { text: "nonexistentword", limit: 2 },
    "skill:only",
  );
  assert.deepEqual(emptyResults, {
    status: "not-found",
    ref: "skill:only",
    total: 0,
    totalPages: 0,
    pageSize: 2,
    hiddenTotal: 0,
  });

  const emptyRef = locateQueryPage(
    snapshot,
    { text: "unrelated", limit: 2 },
    "",
  );
  assert.deepEqual(emptyRef, {
    status: "not-found",
    ref: "",
    total: 1,
    totalPages: 1,
    pageSize: 2,
    hiddenTotal: 0,
  });

  assert.equal(reads, 2);
});
