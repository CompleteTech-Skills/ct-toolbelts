import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { locateQueryMatches } from "../packages/core/src/query-match-locations.ts";
import { resumeQueryAtResult } from "../packages/core/src/query-resume-at-result.ts";

const stated = (value) => ({ value, origin: "stated" });
const query = {
  text: "report annual",
  filters: { category: "business-and-finance" },
  limit: 1,
};
const remaining = "Check balances. Compare monthly reports.";
const description = `Draft annual report. ${remaining}`;

function entry(id, fields) {
  return checkIndexEntry({
    id,
    name: "File Cabinet",
    kind: stated("belt"),
    sources: stated(["synthetic"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  });
}

function fixture() {
  const category = stated(query.filters.category);
  const target = entry("cedar", {
    category,
    description,
    useCases: stated([
      "file receipts",
      "sort reports",
      "send invoices",
      "read a report",
      "sort reports",
    ]),
  });
  // Identical display lines, but the other belts declare their own tasks.
  const tasks = stated([{ verb: "summarize", object: "annual reports" }]);
  const peer = (id) => entry(id, { category, description, tasks });
  const entries = [
    peer("elm"),
    entry("hidden", { tasks }),
    peer("birch"),
    target,
    peer("alder"),
  ];
  return { target, index: { all: () => entries } };
}

function expectedMatch(field, word, { value, origin }, ...indices) {
  return {
    field,
    word,
    origin,
    locations: indices.map((index) => ({
      index,
      value: field === "task" ? taskText(value[index]) : value[index],
      origin,
    })),
  };
}

function descriptionMatch(word, value) {
  return { field: "description", word, locations: [{ index: 0, value }] };
}

function checkResumes(session, order, expected, matches) {
  const position = order.indexOf(expected.id) + 1;
  for (const size of [2, 3]) {
    const resumed = resumeQueryAtResult(session, expected.id, size);
    assert.equal(resumed.status, "found");
    assert.equal(resumed.id, expected.id);
    assert.equal(resumed.position, position);
    assert.equal(resumed.pageSize, size);
    assert.equal(resumed.total, order.length);
    assert.equal(resumed.totalPages, Math.ceil(order.length / size));
    const pageNumber = Math.ceil(position / size);
    const offset = (pageNumber - 1) * size;
    assert.equal(resumed.pageNumber, pageNumber);
    assert.equal(resumed.offset, offset);
    assert.equal(resumed.positionInPage, position - offset);
    assert.deepEqual(
      resumed.page.hits.map((hit) => hit.id),
      order.slice(offset, offset + size),
    );

    const hit = resumed.page.hits[resumed.positionInPage - 1];
    assert.equal(hit.id, expected.id);
    assert.equal(
      hit.line,
      `${expected.name} [belt; ${expected.category.value}] - ${expected.description}`,
    );
    assert.deepEqual(
      hit.matched,
      matches.map(({ field, word }) => ({ field, word })),
    );
    const detail = session.details(hit.id);
    assert.deepEqual(detail, expected);
    assert.deepEqual(locateQueryMatches(hit, detail, query), {
      id: expected.id,
      matches,
    });

    for (const id of ["elm", "hidden"]) {
      const namesake = session.details(id);
      assert.equal(namesake.id, id);
      assert.equal(namesake.name, detail.name);
      assert.throws(() => locateQueryMatches(hit, namesake, query), RangeError);
    }
  }
}

test("moving one report from a task to a use case changes only the fresh session's rank and locations", () => {
  const { target, index } = fixture();
  const before = structuredClone(target);
  before.tasks = {
    origin: "worked-out",
    value: [
      { verb: "draft", object: "annual report" },
      { verb: "check", object: "balances" },
      { verb: "compare", object: "monthly reports" },
    ],
  };
  const category = {
    field: "category",
    word: query.filters.category,
    origin: "stated",
    locations: [{ index: 0, ...before.category }],
  };
  const original = startLocalQuery(index, query);
  const checkOriginal = () =>
    checkResumes(original, ["alder", "birch", "cedar", "elm"], before, [
      category,
      expectedMatch("task", "report", before.tasks, 0, 2),
      expectedMatch("useCase", "report", before.useCases, 1, 3, 4),
      descriptionMatch("report", description),
      expectedMatch("task", "annual", before.tasks, 0),
      descriptionMatch("annual", description),
    ]);
  checkOriginal();

  // Only "annual" loses its higher-weight task match, so elm moves ahead.
  target.description = remaining;
  target.useCases.value.splice(2, 0, "draft annual report");
  const after = structuredClone(target);
  after.tasks = { origin: "worked-out", value: before.tasks.value.slice(1) };
  const fresh = startLocalQuery(index, query);
  checkResumes(fresh, ["alder", "birch", "elm", "cedar"], after, [
    category,
    expectedMatch("task", "report", after.tasks, 1),
    expectedMatch("useCase", "report", after.useCases, 1, 2, 4, 5),
    descriptionMatch("report", remaining),
    expectedMatch("useCase", "annual", after.useCases, 2),
  ]);

  checkOriginal();
  assert.deepEqual(
    original.nextPage().hits.map((hit) => hit.id),
    ["birch"],
  );
});

test("a namesake hidden by its inferred category reports the filter without a visible hit", () => {
  const { index } = fixture();
  const session = startLocalQuery(index, query);
  const hidden = {
    total: 1,
    best: [
      {
        id: "hidden",
        line: "File Cabinet [belt; documents-and-files (worked out)]",
        hiddenBy: ["category"],
      },
    ],
  };
  const visible = resumeQueryAtResult(session, "cedar", 2);
  assert.equal(visible.status, "found");
  assert.deepEqual(visible.page.hidden, hidden);
  assert.deepEqual(resumeQueryAtResult(session, "hidden", 2), {
    status: "not-visible",
    id: "hidden",
    pageSize: 2,
    total: 4,
    totalPages: 2,
    hidden,
  });
  assert.equal(
    resumeQueryAtResult(session, "File Cabinet", 2).status,
    "not-visible",
  );
});
