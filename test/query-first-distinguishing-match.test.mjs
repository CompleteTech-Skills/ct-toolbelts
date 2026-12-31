import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { explainFirstDistinguishingMatches } from "../packages/core/src/query-first-distinguishing-match.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, fields = {}) {
  return {
    id,
    name: "File Kit",
    kind: marked("skill"),
    sources: marked(["example"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

test("each page compares its namesakes with both earlier and later hits", () => {
  const entries = [
    entry("tags", { sourceTags: ["pdf", "print"] }),
    entry("tasks", { tasks: marked([{ verb: "print", object: "PDF" }]) }),
    entry("both", {
      tasks: marked([{ verb: "view", object: "PDF" }]),
      sourceTags: ["print"],
    }),
  ];
  const query = { text: "File PDF print", limit: 1 };
  // The middle hit shares PDF in task with the first and print in tag
  // with the last. Neither neighbor alone accounts for all its evidence.
  const rows = [0, 1, 2].flatMap((offset) =>
    explainFirstDistinguishingMatches(entries, { ...query, offset }),
  );
  assert.deepEqual(
    rows.map(({ id, status, match }) => ({ id, status, match })),
    [
      {
        id: "tasks",
        status: "distinguishing",
        match: { word: "print", field: "task" },
      },
      { id: "both", status: "indistinguishable", match: null },
      {
        id: "tags",
        status: "distinguishing",
        match: { word: "pdf", field: "tag" },
      },
    ],
  );
  assert.match(rows[0].explanation, /print.*task/);
  assert.match(rows[1].explanation, /shared/);
  assert.deepEqual(
    explainFirstDistinguishingMatches(entries, {
      ...query,
      limit: 2,
      offset: 1,
    }),
    rows.slice(1),
  );
});

test("the first unique pair follows search order even with repeated terms and fields", () => {
  const entries = [
    entry("a", { description: "Print PDF", sourceTags: ["print", "print"] }),
    entry("b", { useCases: marked(["print PDF"]) }),
  ];
  const query = { text: "file PRINT print pdf PDFs" };
  const before = structuredClone({ entries, query });
  const page = searchIndex(entries, query);
  const rows = explainFirstDistinguishingMatches(entries, query);
  assert.deepEqual(
    rows.map(({ id }) => id),
    page.hits.map(({ id }) => id),
  );
  assert.deepEqual(
    rows.map(({ match }) => match),
    [
      { word: "print", field: "useCase" },
      { word: "print", field: "tag" },
    ],
  );
  assert.deepEqual(
    rows,
    explainFirstDistinguishingMatches(entries, { text: "file print pdf" }),
  );
  assert.deepEqual({ entries, query }, before);
  assert.deepEqual(searchIndex(entries, query), page);
});

test("a filter removes a competitor while other display names stay separate", () => {
  const entries = [
    entry("a", { description: "extract" }),
    entry("b", { name: " FILE   Kit ", sourceTags: ["extract"] }),
    entry("c", { kind: marked("tool"), description: "extract" }),
    entry("d", { name: "File Kit Plus", description: "extract" }),
  ];
  const query = { text: "extract" };
  const all = explainFirstDistinguishingMatches(entries, query);
  assert.deepEqual(
    all.map(({ id, status }) => [id, status]),
    [
      ["b", "distinguishing"],
      ["a", "indistinguishable"],
      ["c", "indistinguishable"],
      ["d", "distinguishing"],
    ],
  );
  const filtered = { ...query, filters: { kind: "skill" } };
  assert.equal(searchIndex(entries, filtered).hidden.total, 1);
  const rows = explainFirstDistinguishingMatches(entries, filtered);
  assert.deepEqual(
    rows.map(({ id }) => id),
    ["b", "a", "d"],
  );
  assert.deepEqual(rows[1].match, { word: "extract", field: "description" });
  assert.deepEqual(rows[0].match, { word: "extract", field: "tag" });
  assert.deepEqual(
    explainFirstDistinguishingMatches(entries, {
      ...filtered,
      offset: 1,
      limit: 1,
    }),
    [rows[1]],
  );
});

test("a pair can be unique even when both the word and the field are shared", () => {
  const entries = [
    entry("a", { description: "merge", sourceTags: ["split"] }),
    entry("b", { description: "split", sourceTags: ["merge"] }),
  ];
  const rows = explainFirstDistinguishingMatches(entries, {
    text: "merge split",
  });
  assert.deepEqual(
    rows.map(({ match }) => match),
    [
      { field: "description", word: "merge" },
      { field: "tag", word: "merge" },
    ],
  );
});

test("filter-only evidence shared beyond the maximum page size cannot distinguish a hit", () => {
  const entries = Array.from({ length: 51 }, (_, i) =>
    entry(String(i).padStart(2, "0"), { name: "Other" }),
  );
  entries[0].name = entries[50].name = "File Kit";
  const query = { filters: { kind: "skill" }, limit: 1 };
  const [row] = explainFirstDistinguishingMatches(entries, query);
  assert.equal(row.id, "00");
  assert.equal(row.status, "indistinguishable");
  assert.equal(row.match, null);
});

test("empty pages and invalid queries follow searchIndex", () => {
  const entries = [entry("a")];
  assert.deepEqual(
    explainFirstDistinguishingMatches(entries, { text: "absent" }),
    [],
  );
  assert.deepEqual(
    explainFirstDistinguishingMatches(entries, { text: "file", offset: 1 }),
    [],
  );
  assert.throws(
    () => explainFirstDistinguishingMatches(entries, {}),
    TypeError,
  );
  assert.throws(
    () =>
      explainFirstDistinguishingMatches(entries, { text: "file", limit: 51 }),
    RangeError,
  );
});
