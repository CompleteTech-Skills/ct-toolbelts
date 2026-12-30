import assert from "node:assert/strict";
import test from "node:test";
import { createQueryDetailNeighborNavigation } from "../packages/core/src/query-detail-neighbor-navigation.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, category, description) {
  return {
    id,
    name: "Archive Helper",
    description,
    kind: marked("skill"),
    category: marked(category),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

test("moves between visible matches by identity in the original query snapshot", () => {
  let records = [
    entry("skill:a", "documents-and-files", "Archive alpha details."),
    entry("skill:b", "security", "Archive hidden details."),
    entry("skill:c", "documents-and-files", "Archive charlie details."),
  ];
  const index = { all: () => records };
  const session = startLocalQuery(index, {
    text: "archive",
    filters: { category: "documents-and-files" },
    limit: 1,
  });
  const navigation = createQueryDetailNeighborNavigation(session);

  assert.deepEqual(
    session.result.hits.map((hit) => hit.id),
    ["skill:a"],
  );
  assert.equal(session.result.total, 2);
  assert.equal(session.result.hidden.total, 1);

  const firstBoundary = navigation.move("skill:a", "previous");
  assert.deepEqual(firstBoundary, {
    status: "boundary",
    ref: "skill:a",
    position: 1,
    total: 2,
  });

  const next = navigation.move("skill:a", "next");
  assert.equal(next.status, "found");
  assert.equal(next.ref, "skill:c");
  assert.equal(next.position, 2);
  assert.equal(next.total, 2);
  assert.equal(next.details.name, "Archive Helper");
  assert.equal(next.details.description, "Archive charlie details.");
  assert.ok(
    next.matched.some(
      (match) => match.field === "name" && match.word === "archive",
    ),
  );

  const lastBoundary = navigation.move("skill:c", "next");
  assert.deepEqual(lastBoundary, {
    status: "boundary",
    ref: "skill:c",
    position: 2,
    total: 2,
  });
  const previous = navigation.move("skill:c", "previous");
  assert.equal(previous.status, "found");
  assert.equal(previous.ref, "skill:a");
  assert.equal(previous.position, 1);
  assert.equal(previous.details.description, "Archive alpha details.");

  assert.deepEqual(navigation.move("skill:missing", "next"), {
    status: "unavailable",
    total: 2,
  });
  assert.deepEqual(navigation.move("skill:b", "next"), {
    status: "unavailable",
    total: 2,
  });

  records = [entry("skill:new", "documents-and-files", "Archive new details.")];
  assert.equal(navigation.move("skill:a", "next").ref, "skill:c");
  assert.equal(
    navigation.move("skill:c", "previous").details.description,
    "Archive alpha details.",
  );

  const refreshed = createQueryDetailNeighborNavigation(
    startLocalQuery(index, { text: "archive", limit: 1 }),
  );
  assert.deepEqual(refreshed.move("skill:new", "next"), {
    status: "boundary",
    ref: "skill:new",
    position: 1,
    total: 1,
  });
});

test("validates navigation direction", () => {
  const navigation = createQueryDetailNeighborNavigation(
    startLocalQuery(
      {
        all: () => [
          entry("skill:a", "documents-and-files", "Archive details."),
        ],
      },
      { text: "archive" },
    ),
  );
  assert.throws(() => navigation.move("skill:a", "sideways"), TypeError);
});

test("navigation does not change the session next-page cursor", () => {
  const entries = [
    entry("skill:a", "documents-and-files", "Archive alpha details."),
    entry("skill:b", "documents-and-files", "Archive bravo details."),
    entry("skill:c", "documents-and-files", "Archive charlie details."),
  ];
  const index = { all: () => entries };
  const baseline = startLocalQuery(index, { text: "archive", limit: 1 });
  const navigated = startLocalQuery(index, { text: "archive", limit: 1 });
  const expected = baseline.nextPage();

  assert.equal(
    createQueryDetailNeighborNavigation(navigated).move("skill:a", "next").ref,
    "skill:b",
  );
  assert.deepEqual(navigated.nextPage(), expected);
});
