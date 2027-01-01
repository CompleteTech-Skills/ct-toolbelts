import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { createQueryNextFieldMatch } from "../packages/core/src/query-next-field-match.ts";

const stated = (value) => ({ value, origin: "stated" });
const tasks = (...objects) =>
  stated(objects.map((object) => ({ verb: "check", object })));

function entry(id, fields) {
  return {
    id,
    name: "Page inspector",
    kind: stated("skill"),
    category: stated("documents-and-files"),
    sources: stated(["synthetic"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

const spellings = ["ＰＤＦ", "PDF", "pdf"];
const query = { text: `${spellings.join(" ")} archive`, limit: 1 };
const entries = [
  entry("pages", { tasks: tasks("pdf pages") }),
  entry("description-only", { description: "A PDF preview." }),
  entry("hidden", {
    category: stated("testing-and-quality"),
    tasks: tasks("ＰＤＦ margins"),
    description: "PDF quality report.",
  }),
  // The task matches a different query word from the description.
  entry("split", {
    tasks: tasks("archive labels"),
    description: "ＰＤＦ notes.",
  }),
  entry("repeated", {
    tasks: tasks("ＰＤＦ and PDF copies", "pdf metadata"),
    description: "A pdf archive.",
  }),
  entry("bookmarks", { tasks: tasks("PDF bookmarks") }),
  entry("unrelated", { tasks: tasks("image dimensions") }),
];
const index = { all: () => entries };

function assertWalk(navigation, direction, path, excluded) {
  let ref = path[0].ref;
  for (const target of path.slice(1)) {
    const move = navigation.move(ref, direction);
    assert.deepEqual(move, { status: "found", ...target });
    assert.equal(move.details.id, target.ref);
    ref = move.ref;
  }

  const { position, matchPosition, total, matchTotal } = path.at(-1);
  assert.deepEqual(navigation.move(ref, direction), {
    status: "no-further-match",
    direction,
    ref,
    position,
    matchPosition,
    total,
    matchTotal,
  });
  for (const { id } of excluded) {
    assert.deepEqual(navigation.move(id, direction), {
      status: "unavailable",
      total,
      matchTotal,
    });
  }
}

function prepareWalk(session, field, expectedIds) {
  const ranked = session.rankedEvidence();
  assert.equal(ranked.length, session.result.total);
  assert.equal(session.result.nextOffset, 1);
  const matches = ranked
    .map((hit, i) => ({ ...hit, position: i + 1 }))
    .filter(({ matched }) =>
      matched.some((match) => match.field === field && match.word === "pdf"),
    );
  // Check membership independently but take the order from the session.
  assert.deepEqual(matches.map(({ id }) => id).sort(), expectedIds.toSorted());

  const route = matches.map(({ id, position, matched }, i) => ({
    ref: id,
    position,
    total: ranked.length,
    matchPosition: i + 1,
    matchTotal: matches.length,
    details: session.details(id),
    matched,
  }));
  const navigators = spellings.map((word) =>
    createQueryNextFieldMatch(session, field, word),
  );
  const excluded = entries.filter(({ id }) => !expectedIds.includes(id));

  return () => {
    for (const navigation of navigators) {
      assertWalk(navigation, "next", route, excluded);
      assertWalk(navigation, "previous", route.toReversed(), excluded);
    }
  };
}

for (const [field, ids] of [
  ["task", ["bookmarks", "pages", "repeated"]],
  ["description", ["description-only", "repeated", "split"]],
]) {
  test(`colliding PDF spellings visit each visible ${field} match once in both directions`, () => {
    const filtered = startLocalQuery(index, {
      ...query,
      filters: { category: "documents-and-files" },
    });
    assert.equal(filtered.result.total, 5);
    assert.equal(filtered.result.hidden.total, 1);
    assert.deepEqual(
      filtered.result.hidden.best.map(({ id, hiddenBy }) => [id, hiddenBy]),
      [["hidden", ["category"]]],
    );
    const walkFiltered = prepareWalk(filtered, field, ids);
    walkFiltered();

    const relaxed = startLocalQuery(index, query);
    assert.equal(relaxed.result.total, 6);
    assert.equal(relaxed.result.hidden.total, 0);
    const walkRelaxed = prepareWalk(relaxed, field, [...ids, "hidden"]);
    walkRelaxed();
    walkFiltered();
  });
}
