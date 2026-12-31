import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function makeIndex(entries) {
  return {
    all() {
      return entries;
    },
  };
}

function taskKey(task) {
  return `${task.verb}\0${task.object.toLowerCase()}`;
}

function assertNoDuplicateTasks(entry) {
  const tasks = entry.tasks?.value;
  if (!tasks) return;
  const seen = new Set();
  for (const task of tasks) {
    const key = taskKey(task);
    assert.equal(
      seen.has(key),
      false,
      `duplicate task "${task.verb} ${task.object}" on ${entry.id}`,
    );
    seen.add(key);
  }
}

function assertNoDuplicateStrings(values, label, entryId) {
  if (!values) return;
  const seen = new Set();
  for (const value of values) {
    const key = value.toLowerCase();
    assert.equal(
      seen.has(key),
      false,
      `duplicate ${label} "${value}" on ${entryId}`,
    );
    seen.add(key);
  }
}

function buildFixtures() {
  return [
    {
      id: 'skill:["repo","example/skills","skills/audit-access"]',
      name: "Audit access helper",
      description:
        "Checks repository permissions and security alerts. Use this skill when reviewing contributor access.",
      kind: marked("skill"),
      tasks: marked([
        { verb: "review", object: "repository permissions" },
        { verb: "flag", object: "broad access rules" },
      ]),
      sources: marked(["synthetic-catalog"]),
      sourceTags: ["security", "audit"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'tool:["npm","@example/pdf-tools","extract_text"]',
      name: "PDF text extractor",
      description:
        "Extracts searchable text from uploaded PDF documents. Use when turning scanned files into markdown.",
      kind: marked("tool"),
      sources: marked(["synthetic-catalog"]),
      sourceTags: ["documents", "pdf"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'tool:["npm","@example/test-runner","verify_suite"]',
      name: "scan-regression-suite",
      description: "Reports unstable checks across builds.",
      kind: marked("tool"),
      category: marked("testing-and-quality"),
      sources: marked(["synthetic-catalog"]),
      sourceCategories: ["quality"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'belt:["repo","example/belts","belts/expense-check"]',
      name: "Expense check belt",
      description:
        "Compares monthly invoices against budgets. Do not use this skill when filing personal taxes. Use this skill when closing team expenses.",
      kind: marked("belt"),
      useCases: marked(["preparing monthly finance reviews"]),
      sources: marked(["synthetic-catalog"]),
      sourceTags: ["finance", "invoice"],
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'belt:["repo","example/belts","belts/draft-notes"]',
      name: "draft-release-notes",
      description: "Prepares clear summaries for internal updates.",
      kind: marked("belt"),
      category: marked("writing-and-content"),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    },
    {
      id: 'skill:["repo","example/skills","skills/opaque-widget"]',
      name: "Helper widget",
      description: "Handles routine items for the workspace.",
      kind: marked("skill"),
      sources: marked(["synthetic-catalog"]),
      private: false,
      mayBeSaved: true,
    },
  ];
}

test("repeated enrichment via inferFields and startLocalQuery is idempotent for synthetic skill, tool, and belt entries", () => {
  const originals = deepFreeze(buildFixtures());
  const originalSnapshot = structuredClone(originals);

  for (const entry of originals) {
    assert.doesNotThrow(() => checkIndexEntry(entry));
  }

  const onceEnriched = deepFreeze(originals.map((entry) => inferFields(entry)));
  const onceSnapshot = structuredClone(onceEnriched);
  const twiceEnriched = onceEnriched.map((entry) => inferFields(entry));

  assert.deepEqual(originals, originalSnapshot);
  assert.deepEqual(onceEnriched, onceSnapshot);
  assert.deepEqual(twiceEnriched, onceEnriched);

  const singleSession = startLocalQuery(makeIndex(originals), {
    text: "audit pdf regression expense notes widget",
    limit: 50,
  });
  const doubleSession = startLocalQuery(makeIndex(onceEnriched), {
    text: "audit pdf regression expense notes widget",
    limit: 50,
  });

  assert.deepEqual(doubleSession.result, singleSession.result);

  for (const [index, original] of originals.entries()) {
    const once = onceEnriched[index];
    const twice = twiceEnriched[index];
    const singleDetails = singleSession.details(original.id);
    const doubleDetails = doubleSession.details(original.id);

    assert.doesNotThrow(() => checkIndexEntry(once));
    assert.doesNotThrow(() => checkIndexEntry(twice));
    assert.ok(singleDetails);
    assert.ok(doubleDetails);
    assert.doesNotThrow(() => checkIndexEntry(singleDetails));
    assert.doesNotThrow(() => checkIndexEntry(doubleDetails));

    assert.deepEqual(singleDetails, once);
    assert.deepEqual(doubleDetails, once);
    assert.deepEqual(doubleDetails, singleDetails);

    assertNoDuplicateTasks(once);
    assertNoDuplicateTasks(twice);
    assertNoDuplicateTasks(doubleDetails);
    assertNoDuplicateStrings(once.useCases?.value, "useCase", original.id);
    assertNoDuplicateStrings(twice.useCases?.value, "useCase", original.id);
    assertNoDuplicateStrings(
      doubleDetails.useCases?.value,
      "useCase",
      original.id,
    );

    for (const field of ["category", "tasks", "useCases"]) {
      if (original[field]?.origin === "stated") {
        assert.deepEqual(once[field], original[field]);
        assert.deepEqual(twice[field], original[field]);
        assert.deepEqual(singleDetails[field], original[field]);
        assert.deepEqual(doubleDetails[field], original[field]);
      } else {
        assert.equal(twice[field]?.origin, once[field]?.origin);
        assert.equal(
          doubleDetails[field]?.origin,
          singleDetails[field]?.origin,
        );
        if (once[field] !== undefined) {
          assert.equal(once[field].origin, "worked-out");
          assert.equal(twice[field].origin, "worked-out");
          assert.equal(doubleDetails[field].origin, "worked-out");
        }
      }
    }
  }

  // Spot-check stated preservation and cautious worked-out inference.
  const auditSkill = doubleSession.details(originals[0].id);
  assert.deepEqual(auditSkill.category, marked("security", "worked-out"));
  assert.deepEqual(auditSkill.tasks, originals[0].tasks);
  assert.deepEqual(
    auditSkill.useCases,
    marked(["reviewing contributor access"], "worked-out"),
  );

  const pdfTool = doubleSession.details(originals[1].id);
  assert.deepEqual(
    pdfTool.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    pdfTool.tasks,
    marked(
      [
        {
          verb: "extract",
          object: "searchable text from uploaded PDF documents",
        },
      ],
      "worked-out",
    ),
  );
  assert.deepEqual(
    pdfTool.useCases,
    marked(["turning scanned files into markdown"], "worked-out"),
  );

  const regressionTool = doubleSession.details(originals[2].id);
  assert.deepEqual(regressionTool.category, originals[2].category);
  assert.deepEqual(
    regressionTool.tasks,
    marked([{ verb: "scan", object: "regression suite" }], "worked-out"),
  );
  assert.equal(regressionTool.useCases, undefined);

  const expenseBelt = doubleSession.details(originals[3].id);
  assert.deepEqual(
    expenseBelt.category,
    marked("business-and-finance", "worked-out"),
  );
  assert.deepEqual(
    expenseBelt.tasks,
    marked(
      [{ verb: "compare", object: "monthly invoices against budgets" }],
      "worked-out",
    ),
  );
  assert.deepEqual(expenseBelt.useCases, originals[3].useCases);

  const notesBelt = doubleSession.details(originals[4].id);
  assert.deepEqual(notesBelt.category, originals[4].category);
  assert.deepEqual(
    notesBelt.tasks,
    marked([{ verb: "draft", object: "release notes" }], "worked-out"),
  );
  assert.equal(notesBelt.useCases, undefined);
});

test("uncertain control remains conservative across repeated inferFields and startLocalQuery passes", () => {
  const control = deepFreeze(buildFixtures()[5]);
  const snapshot = structuredClone(control);

  const once = inferFields(control);
  const twice = inferFields(deepFreeze(structuredClone(once)));
  const singleSession = startLocalQuery(makeIndex([control]), {
    text: "helper widget",
  });
  const doubleSession = startLocalQuery(makeIndex([deepFreeze(once)]), {
    text: "helper widget",
  });

  assert.deepEqual(control, snapshot);
  assert.deepEqual(twice, once);
  assert.deepEqual(doubleSession.result, singleSession.result);

  for (const candidate of [
    once,
    twice,
    singleSession.details(control.id),
    doubleSession.details(control.id),
  ]) {
    assert.ok(candidate);
    assert.deepEqual(candidate.category, marked("other", "worked-out"));
    assert.equal(candidate.tasks, undefined);
    assert.equal(candidate.useCases, undefined);
  }
});

test("second pass does not manufacture additional evidence from prior worked-out guesses", () => {
  const base = deepFreeze({
    id: 'tool:["npm","@example/plain","plain_tool"]',
    name: "Plain utility",
    description: "Performs a routine action for a workspace.",
    kind: marked("tool"),
    category: marked("security", "worked-out"),
    tasks: marked(
      [{ verb: "audit", object: "cloud firewall rules" }],
      "worked-out",
    ),
    useCases: marked(["investigating network incidents"], "worked-out"),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
  });
  const snapshot = structuredClone(base);

  const enriched = inferFields(base);
  const session = startLocalQuery(makeIndex([base]), {
    text: "firewall incidents",
  });

  assert.deepEqual(base, snapshot);
  assert.deepEqual(enriched.category, marked("other", "worked-out"));
  assert.equal(enriched.tasks, undefined);
  assert.equal(enriched.useCases, undefined);
  assert.deepEqual(session.details(base.id), enriched);
  assert.equal(session.result.total, 0);
  assert.deepEqual(session.result.hits, []);
});

test("search matches and pagination stay identical between single and double enrichment", () => {
  const originals = deepFreeze(buildFixtures());
  const onceEnriched = deepFreeze(originals.map((entry) => inferFields(entry)));

  const queries = [
    { text: "audit pdf regression expense notes widget", limit: 2 },
    { text: "security permissions", limit: 10 },
    { text: "pdf", filters: { kind: "tool" }, limit: 10 },
    {
      text: "monthly invoices",
      filters: { kind: "belt", category: "business-and-finance" },
      limit: 10,
    },
    { text: "regression", filters: { task: "scan" }, limit: 10 },
    {
      text: "contributor access",
      filters: { useCase: "reviewing" },
      limit: 10,
    },
    { text: "routine workspace", filters: { category: "other" }, limit: 10 },
    { text: "personal taxes", limit: 10 },
  ];

  for (const query of queries) {
    const singleSession = startLocalQuery(makeIndex(originals), query);
    const doubleSession = startLocalQuery(makeIndex(onceEnriched), query);

    assert.deepEqual(doubleSession.result, singleSession.result);

    if (query.limit === 2) {
      let singlePage = singleSession.result;
      let doublePage = doubleSession.result;
      while (singlePage.nextOffset !== undefined) {
        singlePage = singleSession.nextPage(singlePage);
        doublePage = doubleSession.nextPage(doublePage);
        assert.deepEqual(doublePage, singlePage);
      }
      assert.equal(doubleSession.nextPage(doublePage), undefined);
    }
  }
});
