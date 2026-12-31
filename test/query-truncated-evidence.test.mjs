import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  explainQueryTruncatedEvidence,
  explainTruncatedHit,
} from "../packages/core/src/query-truncated-evidence.ts";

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
    replace(nextEntries) {
      entries = nextEntries.map((item) => structuredClone(item));
    },
  };
}

test("returns no explanation when matched words are visible in the short line", () => {
  const index = memoryIndex([
    makeEntry("visible-name", {
      name: "Audit Helper",
      description: "Checks audit logs",
      category: marked("security"),
    }),
  ]);
  const session = startLocalQuery(index, { text: "audit" });
  const explained = explainQueryTruncatedEvidence(session);

  assert.equal(explained.explainedCount, 0);
  assert.equal(explained.hits.length, 1);
  assert.equal(explained.hits[0].line, session.result.hits[0].line);
  assert.equal(explained.hits[0].explanation, undefined);
});

test("distinguishes omitted fields from text beyond a clipped description", () => {
  const longPadding = "summary ".repeat(24);
  const index = memoryIndex([
    makeEntry("both-reasons", {
      name: "Compact Helper",
      description: `${longPadding}retention`,
      tasks: marked([{ verb: "verify", object: "checksums" }]),
      useCases: marked(["offline release review"]),
      sourceTags: ["compliance"],
    }),
  ]);
  const session = startLocalQuery(index, {
    text: "checksums offline compliance retention",
  });
  const explained = explainQueryTruncatedEvidence(session);
  const explanation = explained.hits[0].explanation;

  assert.equal(explained.explainedCount, 1);
  assert.ok(explanation !== undefined);
  assert.deepEqual(explanation.matches, [
    { field: "task", word: "checksums", reason: "omitted-field" },
    { field: "useCase", word: "offline", reason: "omitted-field" },
    { field: "tag", word: "compliance", reason: "omitted-field" },
    { field: "description", word: "retention", reason: "clipped-description" },
  ]);
  assert.deepEqual(explanation.omittedFields, ["task", "useCase", "tag"]);
  assert.deepEqual(explanation.clippedFields, ["description"]);
  assert.deepEqual(explanation.words, [
    "checksums",
    "offline",
    "compliance",
    "retention",
  ]);
  assert.match(explanation.text, /omitted field: task\(checksums\)/);
  assert.match(
    explanation.text,
    /clipped description: description\(retention\)/,
  );
});

test("handles long names that clip the name and omit the description", () => {
  const longName = `${"Catalog ".repeat(24)}quarantine`;
  const index = memoryIndex([
    makeEntry("long-name", {
      name: longName,
      description: "Additional ledger metadata",
      category: marked("software-development"),
    }),
  ]);
  const session = startLocalQuery(index, { text: "quarantine ledger" });
  const explained = explainQueryTruncatedEvidence(session);
  const explanation = explained.hits[0].explanation;

  assert.equal(explained.explainedCount, 1);
  assert.ok(explanation !== undefined);
  assert.deepEqual(explanation.matches, [
    { field: "name", word: "quarantine", reason: "clipped-name" },
    { field: "description", word: "ledger", reason: "omitted-field" },
  ]);
  assert.deepEqual(explanation.omittedFields, ["description"]);
  assert.deepEqual(explanation.clippedFields, ["name"]);
  assert.match(explanation.text, /clipped name: name\(quarantine\)/);
  assert.match(explanation.text, /omitted field: description\(ledger\)/);
});

test("reports multiple matching fields and deduplicates repeated query words", () => {
  const index = memoryIndex([
    makeEntry("multi-field", {
      name: "Plain Utility",
      description: `${"detail ".repeat(28)}audit`,
      tasks: marked([{ verb: "review", object: "audits" }]),
      useCases: marked(["audit report"]),
      sourceCategories: ["audit-records"],
      sourceTags: ["audit"],
    }),
  ]);
  const session = startLocalQuery(index, { text: "audit audit" });
  const explained = explainQueryTruncatedEvidence(session);
  const explanation = explained.hits[0].explanation;

  assert.ok(explanation !== undefined);
  assert.deepEqual(explanation.matches, [
    { field: "task", word: "audit", reason: "omitted-field" },
    { field: "useCase", word: "audit", reason: "omitted-field" },
    { field: "category", word: "audit", reason: "omitted-field" },
    { field: "tag", word: "audit", reason: "omitted-field" },
    { field: "description", word: "audit", reason: "clipped-description" },
  ]);
  assert.deepEqual(explanation.words, ["audit"]);

  // Direct helper call also deduplicates repeated (field, word) pairs.
  const entry = session.details("multi-field");
  const duplicateHit = {
    id: "multi-field",
    line: session.result.hits[0].line,
    matched: [
      { field: "task", word: "audit" },
      { field: "task", word: "audit" },
    ],
  };
  assert.deepEqual(explainTruncatedHit(duplicateHit, entry).matches, [
    { field: "task", word: "audit", reason: "omitted-field" },
  ]);
});

test("handles filter-only queries without flagging visible category or kind slugs", () => {
  const index = memoryIndex([
    makeEntry("filter-match", {
      name: "Simple Tool",
      kind: marked("skill"),
      category: marked("software-development"),
      tasks: marked([{ verb: "deploy", object: "containers" }]),
      useCases: marked(["release pipelines"]),
    }),
  ]);

  const visibleFilter = startLocalQuery(index, {
    filters: { kind: "skill", category: "software-development" },
  });
  const visibleExplained = explainQueryTruncatedEvidence(visibleFilter);
  assert.equal(visibleExplained.explainedCount, 0);
  assert.equal(visibleExplained.hits[0].explanation, undefined);

  const hiddenFieldFilter = startLocalQuery(index, {
    filters: {
      kind: "skill",
      category: "software-development",
      task: "deploy container",
      useCase: "release pipeline",
    },
  });
  const hiddenExplained = explainQueryTruncatedEvidence(hiddenFieldFilter);
  assert.equal(hiddenExplained.explainedCount, 1);
  assert.deepEqual(hiddenExplained.hits[0].explanation.matches, [
    { field: "task", word: "deploy", reason: "omitted-field" },
    { field: "task", word: "container", reason: "omitted-field" },
    { field: "useCase", word: "release", reason: "omitted-field" },
    { field: "useCase", word: "pipeline", reason: "omitted-field" },
  ]);
});

test("uses index-search word matching conventions for stemming, NFKC, and CJK", () => {
  const index = memoryIndex([
    makeEntry("stem-visible", { name: "Report Builders" }),
    makeEntry("nfkc-visible", { name: "株式会社" }),
    makeEntry("cjk-hidden", {
      name: "Basic Tool",
      tasks: marked([{ verb: "search", object: "日本語データ" }]),
    }),
  ]);

  const stemSession = startLocalQuery(index, { text: "builder" });
  assert.equal(explainQueryTruncatedEvidence(stemSession).explainedCount, 0);

  const nfkcSession = startLocalQuery(index, { text: "㍿" });
  assert.equal(explainQueryTruncatedEvidence(nfkcSession).explainedCount, 0);

  const cjkSession = startLocalQuery(index, { text: "日本語" });
  const cjkExplained = explainQueryTruncatedEvidence(cjkSession);
  assert.equal(cjkExplained.explainedCount, 1);
  assert.deepEqual(cjkExplained.hits[0].explanation.matches, [
    { field: "task", word: "日本語", reason: "omitted-field" },
  ]);
});

test("preserves order, default line, cursor, and snapshot across later pages", () => {
  const initialEntries = [
    makeEntry("a", {
      name: "Alpha Tool",
      tasks: marked([{ verb: "verify", object: "audit" }]),
    }),
    makeEntry("b", {
      name: "Beta Audit Tool",
      tasks: marked([{ verb: "verify", object: "audit" }]),
    }),
    makeEntry("c", {
      name: "Gamma Tool",
      description: `${"notes ".repeat(30)}audit`,
    }),
  ];
  const index = memoryIndex(initialEntries);
  const session = startLocalQuery(index, { text: "audit", limit: 1 });
  const firstBefore = structuredClone(session.result);

  // Mutate live index after session starts; explanations must still read snapshot.
  index.replace([
    makeEntry("a", { name: "Completely Replaced" }),
    makeEntry("c", { name: "Replaced Gamma" }),
  ]);

  const firstExplained = explainQueryTruncatedEvidence(session);
  assert.deepEqual(session.result, firstBefore);
  assert.deepEqual(
    firstExplained.hits.map((hit) => hit.id),
    firstBefore.hits.map((hit) => hit.id),
  );
  assert.equal(firstExplained.hits[0].line, firstBefore.hits[0].line);
  assert.equal(firstExplained.explainedCount, 0);

  // Cursor was not advanced, so nextPage() still returns page 2.
  const page2 = session.nextPage();
  assert.ok(page2 !== undefined);
  assert.equal(page2.hits[0].id, "a");
  const page2Explained = explainQueryTruncatedEvidence(session, page2);
  assert.equal(page2Explained.hits[0].line, page2.hits[0].line);
  assert.deepEqual(page2Explained.hits[0].explanation.matches, [
    { field: "task", word: "audit", reason: "omitted-field" },
  ]);

  // Page 3 has clipped description evidence from the original snapshot.
  const page3 = session.nextPage(page2);
  assert.ok(page3 !== undefined);
  assert.equal(page3.hits[0].id, "c");
  const page3Explained = explainQueryTruncatedEvidence(session, page3);
  assert.equal(page3Explained.hits[0].line, page3.hits[0].line);
  assert.deepEqual(page3Explained.hits[0].explanation.matches, [
    { field: "description", word: "audit", reason: "clipped-description" },
  ]);

  // Rejects hits that do not belong to the session snapshot.
  const foreignResult = searchIndex(
    [makeEntry("foreign", { name: "Audit foreign" })],
    { text: "audit" },
  );
  assert.throws(
    () => explainQueryTruncatedEvidence(session, foreignResult),
    /missing from session snapshot/,
  );
});

test("rejects invalid session and hit arguments", () => {
  assert.throws(
    () => explainQueryTruncatedEvidence(null),
    /session must be a local query session/,
  );
  assert.throws(
    () => explainTruncatedHit(null, makeEntry("a")),
    /hit must be an object/,
  );
  assert.throws(
    () => explainTruncatedHit({ id: "a", line: "x", matched: [] }, null),
    /entry must be an object/,
  );
});
