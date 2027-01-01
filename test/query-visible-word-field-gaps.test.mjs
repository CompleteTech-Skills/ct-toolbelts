import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { explainTruncatedHit } from "../packages/core/src/query-truncated-evidence.ts";
import {
  explainQueryVisibleWordFieldGaps,
  explainVisibleWordFieldGaps,
} from "../packages/core/src/query-visible-word-field-gaps.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const makeEntry = (id, overrides = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

function memoryIndex(initialEntries) {
  let entries = initialEntries.map((item) => structuredClone(item));
  return {
    all: () => entries.map((item) => structuredClone(item)),
  };
}

test("visible-only control reports no field gaps", () => {
  const entry = makeEntry("visible-only", {
    name: "Audit Helper",
    description: "Checks logs",
    category: marked("security"),
  });
  const query = { text: "audit", filters: { category: "security" } };
  const result = searchIndex([entry], query);
  const hit = result.hits[0];

  assert.equal(explainTruncatedHit(hit, entry), undefined);

  const report = explainVisibleWordFieldGaps(hit, entry, query);
  assert.equal(report.id, "visible-only");
  assert.equal(report.line, hit.line);
  assert.equal(report.visibleOnly, true);
  assert.deepEqual(report.gaps, []);
  assert.deepEqual(report.omittedFields, []);
  assert.deepEqual(report.clippedFields, []);
  assert.deepEqual(report.words, []);
});

test("category repeated in a name exposes unrendered sourceCategories with original spelling", () => {
  const entry = makeEntry("cat-in-name", {
    name: "Security Review Helper",
    category: marked("security", "worked-out"),
    sourceCategories: ["security", "Security-Ops"],
  });
  const query = { text: "security" };
  const result = searchIndex([entry], query);
  const hit = result.hits[0];

  // Whole-line helper sees "security" on the line and returns undefined.
  assert.equal(explainTruncatedHit(hit, entry), undefined);

  const report = explainVisibleWordFieldGaps(hit, entry, query);
  assert.equal(report.visibleOnly, false);
  assert.deepEqual(report.omittedFields, ["category"]);
  assert.deepEqual(report.clippedFields, []);
  assert.deepEqual(report.words, ["security"]);
  assert.equal(report.gaps.length, 1);
  assert.deepEqual(report.gaps[0], {
    field: "category",
    word: "security",
    reason: "omitted-field",
    wordVisibleElsewhere: true,
    evidenceSource: "text",
    locations: [{ index: 1, value: "Security-Ops" }],
  });
});

test("clipped description matching an exposed tag word reports both gaps while visible in name", () => {
  const padding = "details ".repeat(24);
  const entry = makeEntry("clipped-desc-and-tag", {
    name: "Retention Helper",
    description: `${padding}Retention`,
    sourceTags: ["RETENTION"],
  });
  const query = { text: "retention" };
  const result = searchIndex([entry], query);
  const hit = result.hits[0];

  assert.equal(explainTruncatedHit(hit, entry), undefined);

  const report = explainVisibleWordFieldGaps(hit, entry, query);
  assert.equal(report.visibleOnly, false);
  assert.deepEqual(report.omittedFields, ["tag"]);
  assert.deepEqual(report.clippedFields, ["description"]);
  assert.deepEqual(report.words, ["retention"]);
  assert.deepEqual(report.gaps, [
    {
      field: "tag",
      word: "retention",
      reason: "omitted-field",
      wordVisibleElsewhere: true,
      evidenceSource: "text",
      locations: [{ index: 0, value: "RETENTION" }],
    },
    {
      field: "description",
      word: "retention",
      reason: "clipped-description",
      wordVisibleElsewhere: true,
      evidenceSource: "text",
      locations: [{ index: 0, value: `${padding}Retention` }],
    },
  ]);
});

test("inferred tasks preserve worked-out provenance and distinguish filter evidence from text", () => {
  const entry = makeEntry("inferred-task", {
    name: "Audit Guard",
    tasks: marked([{ verb: "verify", object: "Audit Configs" }], "worked-out"),
    useCases: marked(["compliance review"], "stated"),
  });
  const query = {
    text: "audit",
    filters: { task: "audit", useCase: "compliance", kind: "skill" },
  };
  const result = searchIndex([entry], query);
  const hit = result.hits[0];

  const report = explainVisibleWordFieldGaps(hit, entry, query);
  assert.equal(report.visibleOnly, false);

  const taskGap = report.gaps.find((gap) => gap.field === "task");
  assert.deepEqual(taskGap, {
    field: "task",
    word: "audit",
    reason: "omitted-field",
    wordVisibleElsewhere: true,
    evidenceSource: "both",
    origin: "worked-out",
    locations: [
      { index: 0, value: "verify Audit Configs", origin: "worked-out" },
    ],
  });

  const useCaseGap = report.gaps.find((gap) => gap.field === "useCase");
  assert.deepEqual(useCaseGap, {
    field: "useCase",
    word: "compliance",
    reason: "omitted-field",
    wordVisibleElsewhere: false,
    evidenceSource: "filter",
    origin: "stated",
    locations: [{ index: 0, value: "compliance review", origin: "stated" }],
  });

  // kind is visible in the suffix [skill], so it is not reported as a gap.
  assert.equal(
    report.gaps.some((gap) => gap.field === "kind"),
    false,
  );
});

test("without query, evidenceSource is unknown and filter-only task word is still detected", () => {
  const entry = makeEntry("filter-only-task", {
    name: "Check Runner",
    tasks: marked([{ verb: "check", object: "Checksums" }], "worked-out"),
  });
  const query = { filters: { task: "check" } };
  const hit = searchIndex([entry], query).hits[0];

  const withQuery = explainVisibleWordFieldGaps(hit, entry, query);
  assert.equal(withQuery.gaps[0].evidenceSource, "filter");
  assert.equal(withQuery.gaps[0].wordVisibleElsewhere, true);
  assert.equal(withQuery.gaps[0].origin, "worked-out");

  const withoutQuery = explainVisibleWordFieldGaps(hit, entry);
  assert.equal(withoutQuery.gaps[0].evidenceSource, "unknown");
  assert.equal(withoutQuery.gaps[0].wordVisibleElsewhere, true);
});

test("repeated values keep distinct location indices and duplicate matched pairs are deduplicated", () => {
  const entry = makeEntry("repeated-values", {
    name: "Audit Utility",
    tasks: marked([
      { verb: "review", object: "Audit Logs" },
      { verb: "review", object: "Audit Logs" },
    ]),
    sourceTags: ["audit", "Audit"],
  });
  const query = { text: "audit" };
  const baseHit = searchIndex([entry], query).hits[0];
  const hitWithDuplicate = {
    ...baseHit,
    matched: [...baseHit.matched, { field: "task", word: "audit" }],
  };

  const report = explainVisibleWordFieldGaps(hitWithDuplicate, entry, query);
  assert.equal(report.gaps.length, 2);
  assert.deepEqual(report.gaps[0].locations, [
    { index: 0, value: "review Audit Logs", origin: "stated" },
    { index: 1, value: "review Audit Logs", origin: "stated" },
  ]);
  assert.deepEqual(report.gaps[1].locations, [
    { index: 0, value: "audit" },
    { index: 1, value: "Audit" },
  ]);
});

test("session helper preserves one-line results, order, cursor, and scoring without mutating inputs", () => {
  const entries = [
    makeEntry("a-visible", {
      name: "Audit Alpha",
      category: marked("security"),
      tasks: marked([{ verb: "inspect", object: "reports" }]),
    }),
    makeEntry("b-gap", {
      name: "Audit Beta",
      tasks: marked([{ verb: "run", object: "Audit" }], "worked-out"),
    }),
    makeEntry("c-page2", {
      name: "Audit Gamma",
    }),
  ];
  const query = { text: "audit", limit: 2 };
  const session = startLocalQuery(memoryIndex(entries), query);
  const beforeHits = structuredClone(session.result.hits);
  const beforeEvidence = structuredClone(session.rankedEvidence());
  const beforeNextOffset = session.result.nextOffset;
  const beforeQuery = structuredClone(query);

  const summary = explainQueryVisibleWordFieldGaps(session, query);

  assert.equal(summary.gapHitCount, 1);
  assert.equal(summary.visibleOnlyCount, 1);
  assert.deepEqual(
    summary.hits.map((item) => item.id),
    beforeHits.map((item) => item.id),
  );
  assert.deepEqual(
    summary.hits.map((item) => item.line),
    beforeHits.map((item) => item.line),
  );
  assert.deepEqual(session.result.hits, beforeHits);
  assert.deepEqual(session.rankedEvidence(), beforeEvidence);
  assert.equal(session.result.nextOffset, beforeNextOffset);
  assert.deepEqual(query, beforeQuery);

  // Cursor still advances to the second page as expected.
  const nextPage = session.nextPage();
  assert.ok(nextPage !== undefined);
  assert.equal(nextPage.hits[0].id, "c-page2");
});

test("rejects invalid hit, entry, and session inputs", () => {
  const entry = makeEntry("valid");
  const hit = { id: "valid", line: "valid [skill]", matched: [] };

  assert.throws(() => explainVisibleWordFieldGaps(null, entry), TypeError);
  assert.throws(
    () =>
      explainVisibleWordFieldGaps(
        { id: "valid", line: 123, matched: [] },
        entry,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      explainVisibleWordFieldGaps(
        { id: "other", line: "other [skill]", matched: [] },
        entry,
      ),
    RangeError,
  );
  assert.throws(() => explainQueryVisibleWordFieldGaps(null), TypeError);

  const session = startLocalQuery(memoryIndex([entry]), { text: "valid" });
  assert.throws(
    () =>
      explainQueryVisibleWordFieldGaps(session, undefined, {
        hits: [{ id: "missing", line: "missing [skill]", matched: [] }],
        total: 1,
        hidden: { total: 0, best: [] },
      }),
    TypeError,
  );
  // Keep hit variable referenced to ensure no unused warning.
  assert.equal(hit.id, "valid");
});
