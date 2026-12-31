import assert from "node:assert/strict";
import test from "node:test";
import { createQueryNextFieldMatch } from "../packages/core/src/query-next-field-match.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, { task = "", description = "", name = "Shared Name" } = {}) {
  return {
    id,
    name,
    description,
    tasks: task ? marked([{ verb: "find", object: task }]) : undefined,
    kind: marked("skill"),
    category: marked("documents-and-files"),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function scan(session, field, word) {
  const hits = [];
  for (let offset = 0; offset < session.result.total; offset += 1) {
    const hit = session.readPage({ offset, limit: 1 }).hits[0];
    if (
      hit?.matched.some((match) => match.field === field && match.word === word)
    ) {
      hits.push(hit.id);
    }
  }
  return hits;
}

test("walks matching field evidence in both directions across original ranks", () => {
  const index = {
    all: () => [
      entry("skill:a", { task: "Needle archive", description: "needle" }),
      entry("skill:b", { description: "Needle in the description" }),
      entry("skill:c", { task: "needle task" }),
      entry("skill:d", { task: "other", description: "needle only" }),
    ],
  };
  const session = startLocalQuery(index, { text: "needle", limit: 2 });
  const navigation = createQueryNextFieldMatch(session, "task", "needle");
  const expected = scan(session, "task", "needle");

  assert.deepEqual(expected, ["skill:a", "skill:c"]);
  assert.deepEqual(navigation.move("skill:a", "next"), {
    status: "found",
    ref: "skill:c",
    position: 2,
    total: 4,
    matchPosition: 2,
    matchTotal: 2,
    details: session.details("skill:c"),
    matched: session.readPage({ offset: 1, limit: 1 }).hits[0].matched,
  });
  assert.deepEqual(
    expected
      .slice(1)
      .map((ref, index) => navigation.move(expected[index], "next").ref),
    expected.slice(1),
  );
  assert.deepEqual(
    expected
      .slice(0, -1)
      .reverse()
      .map(
        (ref, index) =>
          navigation.move(expected.at(-1 - index), "previous").ref,
      ),
    expected.slice(0, -1).reverse(),
  );
  assert.equal(navigation.move("skill:c", "next").status, "no-further-match");
  assert.equal(navigation.move("skill:c", "previous").ref, "skill:a");
  assert.equal(
    navigation.move("skill:a", "previous").status,
    "no-further-match",
  );
  assert.equal(navigation.move("skill:b", "next").status, "unavailable");
});

test("matches each hit once and uses the session snapshot after index replacement", () => {
  let records = [
    entry("skill:a", { task: "needle needle needle" }),
    entry("skill:b", { task: "needle" }),
  ];
  const index = { all: () => records };
  const session = startLocalQuery(index, { text: "needle", limit: 1 });
  const navigation = createQueryNextFieldMatch(session, "task", "needle");
  records = [entry("skill:new", { task: "needle" })];

  const next = navigation.move("skill:a", "next");
  assert.equal(next.ref, "skill:b");
  assert.equal(next.position, 2);
  assert.equal(next.matchTotal, 2);
  assert.equal(next.details.id, "skill:b");
  assert.deepEqual(navigation.move("skill:b", "next"), {
    status: "no-further-match",
    ref: "skill:b",
    direction: "next",
    position: 2,
    total: 2,
    matchPosition: 2,
    matchTotal: 2,
  });
});

test("filter-only evidence is traversable while hidden filter failures stay excluded", () => {
  const session = startLocalQuery(
    {
      all: () => [
        entry("skill:a", { task: "needle work" }),
        entry("skill:b", { task: "needle review" }),
        entry("skill:hidden", { task: "unrelated" }),
      ],
    },
    { filters: { task: "needle" }, limit: 1 },
  );
  assert.equal(session.result.hidden.total, 0);
  const navigation = createQueryNextFieldMatch(session, "task", "needle");
  assert.equal(navigation.move("skill:a", "next").ref, "skill:b");
  assert.equal(navigation.move("skill:hidden", "next").status, "unavailable");
});

test("does not confuse equal display names and validates direction", () => {
  const session = startLocalQuery(
    {
      all: () => [
        entry("skill:a", { task: "needle" }),
        entry("skill:b", { task: "needle" }),
      ],
    },
    { text: "needle", limit: 1 },
  );
  const navigation = createQueryNextFieldMatch(session, "task", "needle");
  assert.equal(navigation.move("skill:a", "next").ref, "skill:b");
  assert.throws(() => navigation.move("skill:a", "sideways"), TypeError);
});
