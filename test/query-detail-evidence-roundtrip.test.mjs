import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";
import { indexFieldValueMatchesWord } from "../packages/core/src/index-search.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const stated = (value) => ({ value, origin: "stated" });

function memoryIndex(initialEntries) {
  let entries = initialEntries.map((item) => structuredClone(item));
  return {
    all: () => entries.map((item) => structuredClone(item)),
    replace(nextEntries) {
      entries = nextEntries.map((item) => structuredClone(item));
    },
  };
}

function makeFixture() {
  return [
    checkIndexEntry({
      id: "guard-stated-task",
      name: "Release Guard",
      description: "Review release packages before handoff.",
      kind: stated("skill"),
      category: stated("testing-and-quality"),
      tasks: stated([{ verb: "verify", object: "manifest bundles" }]),
      sources: stated(["synthetic"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "guard-worked-out-task",
      name: "Release Guard",
      description: "Check manifest bundles before handoff.",
      kind: stated("tool"),
      category: stated("security"),
      sources: stated(["synthetic"]),
      private: false,
      mayBeSaved: true,
    }),
    checkIndexEntry({
      id: "guard-use-case",
      name: "Release Guard",
      description: "Prepare release packages before handoff.",
      kind: stated("skill"),
      category: stated("testing-and-quality"),
      tasks: stated([{ verb: "archive", object: "release notes" }]),
      useCases: stated(["offline manifest checks"]),
      sources: stated(["synthetic"]),
      private: false,
      mayBeSaved: true,
    }),
  ];
}

function collectPages(session) {
  const pages = [session.result];
  let current = session.result;
  while (current.nextOffset !== undefined) {
    const next = session.nextPage(current);
    assert.ok(next !== undefined, "expected nextPage when nextOffset is set");
    pages.push(next);
    current = next;
  }
  assert.equal(session.nextPage(current), undefined);
  return {
    pages,
    hits: pages.flatMap((page) => page.hits),
  };
}

function fieldValuesForDetail(detail, field) {
  switch (field) {
    case "name":
      return [detail.name];
    case "description":
      return detail.description !== undefined ? [detail.description] : [];
    case "task":
      return detail.tasks?.value.map(taskText) ?? [];
    case "useCase":
      return detail.useCases?.value ?? [];
    case "category":
      return [
        ...(detail.category !== undefined ? [detail.category.value] : []),
        ...(detail.sourceCategories ?? []),
      ];
    case "tag":
      return detail.sourceTags ?? [];
    case "kind":
      return [detail.kind.value];
    default:
      throw new TypeError(`unexpected matched field: ${field}`);
  }
}

function assertMatchResolvesAgainstDetail(match, detail) {
  const values = fieldValuesForDetail(detail, match.field);
  assert.ok(
    values.length > 0,
    `${detail.id} is missing field ${match.field} for matched word ${match.word}`,
  );
  const ok =
    match.field === "kind"
      ? values.includes(match.word)
      : match.field === "category"
        ? values.includes(match.word) ||
          values.some((value) => indexFieldValueMatchesWord(value, match.word))
        : values.some((value) => indexFieldValueMatchesWord(value, match.word));
  assert.equal(
    ok,
    true,
    `${detail.id}.${match.field} (${JSON.stringify(values)}) does not match ${match.word}`,
  );
}

function resolveHitDetails(session, hits) {
  const detailsById = new Map();
  for (const hit of [...hits].reverse()) {
    const detail = session.details(hit.id);
    assert.ok(detail !== undefined, `missing detail for ${hit.id}`);
    assert.equal(detail.id, hit.id);
    assert.ok(hit.matched.length > 0);
    for (const match of hit.matched) {
      assertMatchResolvesAgainstDetail(match, detail);
    }
    detailsById.set(hit.id, detail);
  }
  return detailsById;
}

function assertFilteredHits(session, hits, expectedEvidence) {
  assert.deepEqual(
    hits.map(({ id, matched }) => ({ id, matched })),
    expectedEvidence,
  );
  const details = resolveHitDetails(session, hits);
  assert.deepEqual(session.rankedEvidence(), expectedEvidence);
  return details;
}

test("traces compact namesake hits back to stated task, worked-out task, and use case in reverse order", () => {
  const index = memoryIndex(makeFixture());
  const session = startLocalQuery(index, { text: "manifest", limit: 1 });

  // Mutate the live index after starting the session to verify snapshot stability.
  index.replace([]);

  const { pages, hits } = collectPages(session);
  assert.equal(pages.length, 3);
  assert.equal(session.result.total, 3);
  assert.equal(hits.length, 3);
  assert.deepEqual(session.result.hidden, { total: 0, best: [] });

  // All three compact hits share the same name.
  for (const hit of hits) {
    assert.match(hit.line, /Release Guard/);
  }

  // Request details in reverse result order and resolve every matched field.
  const detailsById = resolveHitDetails(session, hits);

  // Verify the three distinct match sources and origins.
  const statedHit = hits.find((hit) => hit.id === "guard-stated-task");
  const workedOutHit = hits.find((hit) => hit.id === "guard-worked-out-task");
  const useCaseHit = hits.find((hit) => hit.id === "guard-use-case");

  assert.ok(statedHit !== undefined);
  assert.ok(workedOutHit !== undefined);
  assert.ok(useCaseHit !== undefined);

  assert.deepEqual(statedHit.matched, [{ field: "task", word: "manifest" }]);
  assert.equal(detailsById.get("guard-stated-task").tasks.origin, "stated");

  assert.deepEqual(workedOutHit.matched, [
    { field: "task", word: "manifest" },
    { field: "description", word: "manifest" },
  ]);
  assert.equal(
    detailsById.get("guard-worked-out-task").tasks.origin,
    "worked-out",
  );
  assert.equal(
    detailsById.get("guard-worked-out-task").tasks.value[0].verb,
    "check",
  );

  assert.deepEqual(useCaseHit.matched, [
    { field: "useCase", word: "manifest" },
  ]);
  assert.equal(detailsById.get("guard-use-case").useCases.origin, "stated");

  // Confirm evidence does not falsely cross-resolve onto the wrong namesake.
  const useCaseDetail = detailsById.get("guard-use-case");
  assert.equal(
    fieldValuesForDetail(useCaseDetail, "task").some((value) =>
      indexFieldValueMatchesWord(value, "manifest"),
    ),
    false,
  );
  const statedDetail = detailsById.get("guard-stated-task");
  assert.equal(
    fieldValuesForDetail(statedDetail, "useCase").some((value) =>
      indexFieldValueMatchesWord(value, "manifest"),
    ),
    false,
  );

  // Confirm details() returns an independent clone.
  const detailCopy = session.details("guard-stated-task");
  detailCopy.name = "Mutated";
  assert.equal(session.details("guard-stated-task").name, "Release Guard");

  // Confirm rankedEvidence aligns with the collected compact hits.
  assert.deepEqual(
    session.rankedEvidence(),
    hits.map(({ id, matched }) => ({ id, matched })),
  );
});

test("hides one namesake when a filter changes and reports hidden reason and surviving evidence", () => {
  const index = memoryIndex(makeFixture());

  // Category filter hides the security-categorized worked-out task namesake.
  const byCategory = startLocalQuery(index, {
    text: "manifest",
    filters: { category: "testing-and-quality" },
    limit: 1,
  });
  const categoryResult = collectPages(byCategory);
  assert.equal(byCategory.result.total, 2);
  assert.equal(byCategory.result.hidden.total, 1);
  assert.deepEqual(
    byCategory.result.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [{ id: "guard-worked-out-task", hiddenBy: ["category"] }],
  );
  const categoryDetails = assertFilteredHits(byCategory, categoryResult.hits, [
    {
      id: "guard-stated-task",
      matched: [
        { field: "category", word: "testing-and-quality" },
        { field: "task", word: "manifest" },
      ],
    },
    {
      id: "guard-use-case",
      matched: [
        { field: "category", word: "testing-and-quality" },
        { field: "useCase", word: "manifest" },
      ],
    },
  ]);
  assert.equal(categoryDetails.get("guard-stated-task").tasks.origin, "stated");
  assert.equal(categoryDetails.get("guard-use-case").useCases.origin, "stated");

  // Task filter hides the use-case-only namesake while keeping both task matches.
  const byTask = startLocalQuery(index, {
    text: "manifest",
    filters: { task: "manifest bundle" },
    limit: 1,
  });
  const taskResult = collectPages(byTask);
  assert.equal(byTask.result.total, 2);
  assert.equal(byTask.result.hidden.total, 1);
  assert.deepEqual(
    byTask.result.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [{ id: "guard-use-case", hiddenBy: ["task"] }],
  );
  const taskDetails = assertFilteredHits(byTask, taskResult.hits, [
    {
      id: "guard-stated-task",
      matched: [
        { field: "task", word: "manifest" },
        { field: "task", word: "bundle" },
      ],
    },
    {
      id: "guard-worked-out-task",
      matched: [
        { field: "task", word: "manifest" },
        { field: "task", word: "bundle" },
        { field: "description", word: "manifest" },
      ],
    },
  ]);
  assert.equal(taskDetails.get("guard-stated-task").tasks.origin, "stated");
  assert.equal(
    taskDetails.get("guard-worked-out-task").tasks.origin,
    "worked-out",
  );
});

test("replays identical pages, evidence, hidden reasons, and details from a reordered index", () => {
  const base = makeFixture();
  const orders = [
    base,
    [...base].reverse(),
    [base[2], base[0], base[1]],
    [base[1], base[2], base[0]],
  ];

  const queries = [
    { text: "manifest", limit: 1 },
    {
      text: "manifest",
      filters: { category: "testing-and-quality" },
      limit: 1,
    },
    { text: "manifest", filters: { task: "manifest bundle" }, limit: 1 },
  ];

  for (const query of queries) {
    const snapshots = orders.map((entries) => {
      const session = startLocalQuery(memoryIndex(entries), query);
      const { pages, hits } = collectPages(session);
      const reverseDetails = [...hits]
        .reverse()
        .map((hit) => session.details(hit.id));
      return {
        pages,
        evidence: session.rankedEvidence(),
        reverseDetails,
      };
    });

    for (let i = 1; i < snapshots.length; i++) {
      assert.deepEqual(snapshots[i], snapshots[0]);
    }
  }
});
