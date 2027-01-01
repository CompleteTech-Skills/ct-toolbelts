import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { resumeQueryAtResult } from "../packages/core/src/query-resume-at-result.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, name, kind, category, description) {
  return {
    id,
    name,
    description,
    kind: marked(kind),
    category: marked(category),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

test("resumes at the correct page when growing and shrinking page size", () => {
  const entries = [
    entry(
      "skill:a",
      "Archive Alpha",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:b",
      "Archive Bravo",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:c",
      "Archive Charlie",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:d",
      "Archive Delta",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:e",
      "Archive Echo",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "archive", limit: 2 },
  );

  // Grow from page size 2 to 4: skill:d (position 4) lands on page 1.
  const grown = resumeQueryAtResult(session, "skill:d", 4);
  assert.equal(grown.status, "found");
  assert.equal(grown.offset, 0);
  assert.equal(grown.pageNumber, 1);
  assert.equal(grown.totalPages, 2);
  assert.equal(grown.position, 4);
  assert.equal(grown.positionInPage, 4);
  assert.equal(grown.total, 5);
  assert.deepEqual(
    grown.page.hits.map((hit) => hit.id),
    ["skill:a", "skill:b", "skill:c", "skill:d"],
  );
  assert.equal(grown.page.nextOffset, 4);

  // Shrink from page size 2 to 1: skill:c (position 3) lands on page 3.
  const shrunk = resumeQueryAtResult(session, "skill:c", 1);
  assert.equal(shrunk.status, "found");
  assert.equal(shrunk.offset, 2);
  assert.equal(shrunk.pageNumber, 3);
  assert.equal(shrunk.totalPages, 5);
  assert.equal(shrunk.position, 3);
  assert.equal(shrunk.positionInPage, 1);
  assert.deepEqual(
    shrunk.page.hits.map((hit) => hit.id),
    ["skill:c"],
  );
  assert.equal(shrunk.page.nextOffset, 3);

  // Explicit nextPage continuation from the resumed page uses its nextOffset.
  const continued = session.nextPage(shrunk.page);
  assert.ok(continued !== undefined);
  assert.deepEqual(
    continued.hits.map((hit) => hit.id),
    ["skill:d", "skill:e"],
  );
  assert.equal(continued.nextOffset, undefined);
});

test("handles a final short page with no nextOffset", () => {
  const entries = [
    entry("skill:1", "Archive One", "skill", "documents-and-files", "Archive."),
    entry("skill:2", "Archive Two", "skill", "documents-and-files", "Archive."),
    entry(
      "skill:3",
      "Archive Three",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:4",
      "Archive Four",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:5",
      "Archive Five",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "archive", limit: 2 },
  );

  const resumed = resumeQueryAtResult(session, "skill:5", 2);
  assert.equal(resumed.status, "found");
  assert.equal(resumed.offset, 4);
  assert.equal(resumed.pageNumber, 3);
  assert.equal(resumed.totalPages, 3);
  assert.equal(resumed.position, 5);
  assert.equal(resumed.positionInPage, 1);
  assert.deepEqual(
    resumed.page.hits.map((hit) => hit.id),
    ["skill:5"],
  );
  assert.equal(resumed.page.nextOffset, undefined);
  assert.equal(session.nextPage(resumed.page), undefined);
});

test("matches raw result id across identical display names and never guesses by name", () => {
  const entries = [
    entry(
      "belt:archive",
      "Archive Helper",
      "belt",
      "documents-and-files",
      "Belt archive.",
    ),
    entry(
      "skill:archive",
      "Archive Helper",
      "skill",
      "documents-and-files",
      "Skill archive.",
    ),
    entry(
      "tool:archive",
      "Archive Helper",
      "tool",
      "documents-and-files",
      "Tool archive.",
    ),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    { text: "archive", limit: 1 },
  );

  const toolResumed = resumeQueryAtResult(session, "tool:archive", 2);
  assert.equal(toolResumed.status, "found");
  assert.equal(toolResumed.id, "tool:archive");
  assert.equal(toolResumed.pageNumber, 2);
  assert.equal(toolResumed.position, 3);
  assert.equal(toolResumed.positionInPage, 1);
  assert.deepEqual(
    toolResumed.page.hits.map((hit) => hit.id),
    ["tool:archive"],
  );

  const byDisplayName = resumeQueryAtResult(session, "Archive Helper", 2);
  assert.equal(byDisplayName.status, "not-visible");
  assert.equal(byDisplayName.id, "Archive Helper");
  assert.equal(byDisplayName.total, 3);
  assert.equal(byDisplayName.totalPages, 2);
});

test("reports hidden entries as not-visible and preserves filter explanations", () => {
  const entries = [
    entry(
      "skill:a",
      "Archive Alpha",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry("skill:b", "Archive Hidden", "skill", "security", "Archive."),
    entry(
      "skill:c",
      "Archive Charlie",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];
  const session = startLocalQuery(
    { all: () => entries },
    {
      text: "archive",
      filters: { category: "documents-and-files" },
      limit: 1,
    },
  );

  const visible = resumeQueryAtResult(session, "skill:c", 2);
  assert.equal(visible.status, "found");
  assert.equal(visible.page.hidden.total, 1);
  assert.deepEqual(
    visible.page.hidden.best.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [{ id: "skill:b", hiddenBy: ["category"] }],
  );

  const hidden = resumeQueryAtResult(session, "skill:b", 2);
  assert.equal(hidden.status, "not-visible");
  assert.equal(hidden.id, "skill:b");
  assert.equal(hidden.total, 2);
  assert.equal(hidden.hidden.total, 1);
  assert.deepEqual(
    hidden.hidden.best.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [{ id: "skill:b", hiddenBy: ["category"] }],
  );
});

test("reads from the existing snapshot after the backing index is replaced", () => {
  let records = [
    entry(
      "skill:a",
      "Archive Alpha",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:b",
      "Archive Bravo",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:c",
      "Archive Charlie",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];
  const index = { all: () => records };
  const session = startLocalQuery(index, { text: "archive", limit: 1 });

  records = [
    entry(
      "skill:new",
      "Archive New",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];

  const existing = resumeQueryAtResult(session, "skill:c", 2);
  assert.equal(existing.status, "found");
  assert.equal(existing.pageNumber, 2);
  assert.equal(existing.position, 3);
  assert.deepEqual(
    existing.page.hits.map((hit) => hit.id),
    ["skill:c"],
  );

  const replaced = resumeQueryAtResult(session, "skill:new", 2);
  assert.equal(replaced.status, "not-visible");
  assert.equal(replaced.total, 3);
});

test("does not mutate the implicit session cursor when locating a page", () => {
  const entries = [
    entry(
      "skill:a",
      "Archive Alpha",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:b",
      "Archive Bravo",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
    entry(
      "skill:c",
      "Archive Charlie",
      "skill",
      "documents-and-files",
      "Archive.",
    ),
  ];
  const index = { all: () => entries };
  const baseline = startLocalQuery(index, { text: "archive", limit: 1 });
  const resumed = startLocalQuery(index, { text: "archive", limit: 1 });

  assert.equal(resumeQueryAtResult(resumed, "skill:c", 2).status, "found");
  assert.deepEqual(resumed.nextPage(), baseline.nextPage());
});

test("validates session, resultId and pageSize", () => {
  const session = startLocalQuery(
    {
      all: () => [
        entry(
          "skill:a",
          "Archive Alpha",
          "skill",
          "documents-and-files",
          "Archive.",
        ),
      ],
    },
    { text: "archive" },
  );

  assert.throws(() => resumeQueryAtResult(null, "skill:a", 5), TypeError);
  assert.throws(() => resumeQueryAtResult(session, 42, 5), TypeError);
  assert.throws(() => resumeQueryAtResult(session, "skill:a", 0), RangeError);
  assert.throws(() => resumeQueryAtResult(session, "skill:a", -1), RangeError);
  assert.throws(() => resumeQueryAtResult(session, "skill:a", 1.5), RangeError);
  assert.throws(() => resumeQueryAtResult(session, "skill:a", 51), RangeError);
  assert.throws(() => resumeQueryAtResult(session, "skill:a", NaN), RangeError);

  const emptyId = resumeQueryAtResult(session, "", 5);
  assert.equal(emptyId.status, "not-visible");
  assert.equal(emptyId.total, 1);
});
