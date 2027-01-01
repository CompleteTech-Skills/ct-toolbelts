import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { createQueryNeighborEvidenceReturn } from "../packages/core/src/query-neighbor-evidence-return.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id,
  name,
  category,
  description,
  tasks = [],
  useCases,
  kind = "skill",
}) {
  return {
    id,
    name,
    description,
    kind: marked(kind),
    category: marked(category),
    ...(tasks.length > 0 ? { tasks: marked(tasks) } : {}),
    ...(useCases === undefined ? {} : { useCases: marked(useCases) }),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

test("returns to the exact repeated word occurrence across description and task after stepping to a neighbor", () => {
  const entries = [
    makeEntry({
      id: "skill:a",
      name: "Shared Report Helper",
      category: "documents-and-files",
      description: "Build an archive summary before release.",
      tasks: [
        { verb: "prepare", object: "the archive folder" },
        { verb: "verify", object: "the archive manifest" },
      ],
    }),
    makeEntry({
      id: "skill:b",
      name: "Shared Report Helper",
      category: "documents-and-files",
      description: "Inspect an archive diff.",
      tasks: [
        { verb: "compare", object: "archive copies" },
        { verb: "export", object: "archive notes" },
      ],
    }),
  ];

  const index = { all: () => entries };
  const query = {
    text: "archive",
    filters: { category: "documents-and-files" },
    limit: 1,
  };
  const baseline = startLocalQuery(index, query);
  const navigator = createQueryNeighborEvidenceReturn(index, query);

  // Short list stays unchanged and detailed evidence is loaded on demand.
  assert.deepEqual(navigator.session.result, baseline.result);
  assert.equal(navigator.savedOccurrenceIndex("skill:a"), undefined);
  assert.equal(navigator.savedOccurrenceIndex("skill:b"), undefined);

  const initialA = navigator.inspect("skill:a");
  assert.equal(initialA.status, "found");
  assert.equal(initialA.position, 1);
  assert.equal(initialA.total, 2);
  assert.ok(initialA.evidence.occurrences.length >= 3);

  const taskOccurrencesA = initialA.evidence.occurrences.filter(
    (occ) => occ.field === "task" && occ.word === "archive",
  );
  assert.equal(taskOccurrencesA.length, 2);
  assert.equal(taskOccurrencesA[1].locationIndex, 1);
  assert.equal(taskOccurrencesA[1].value, "verify the archive manifest");

  const descOccurrenceA = initialA.evidence.occurrences.find(
    (occ) => occ.field === "description" && occ.word === "archive",
  );
  assert.ok(descOccurrenceA);

  // Move to the second task occurrence for skill:a.
  const selectedA = navigator.selectOccurrence(
    "skill:a",
    taskOccurrencesA[1].occurrenceIndex,
  );
  assert.equal(selectedA.status, "found");
  assert.equal(selectedA.occurrence.field, "task");
  assert.equal(selectedA.occurrence.locationIndex, 1);
  assert.equal(selectedA.occurrence.value, "verify the archive manifest");

  // Step across the page boundary to skill:b (which shares the same title).
  const movedToB = navigator.move("skill:a", "next");
  assert.equal(movedToB.status, "found");
  assert.equal(movedToB.ref, "skill:b");
  assert.equal(movedToB.position, 2);
  assert.equal(movedToB.total, 2);
  assert.equal(movedToB.details.name, "Shared Report Helper");
  assert.equal(movedToB.evidence.occurrenceIndex, 0);

  // Move evidence on skill:b independently.
  const steppedB = navigator.moveEvidence("skill:b", "next");
  assert.equal(steppedB.status, "found");
  assert.equal(steppedB.occurrenceIndex, 1);
  assert.equal(
    navigator.savedOccurrenceIndex("skill:a"),
    taskOccurrencesA[1].occurrenceIndex,
  );
  assert.equal(navigator.savedOccurrenceIndex("skill:b"), 1);

  // Return to skill:a and confirm the exact previously inspected occurrence is restored.
  const returnedToA = navigator.move("skill:b", "previous");
  assert.equal(returnedToA.status, "found");
  assert.equal(returnedToA.ref, "skill:a");
  assert.equal(returnedToA.position, 1);
  assert.equal(
    returnedToA.evidence.occurrenceIndex,
    taskOccurrencesA[1].occurrenceIndex,
  );
  assert.deepEqual(returnedToA.evidence.occurrence, taskOccurrencesA[1]);

  // Step forward to skill:b again and confirm skill:b kept its own position.
  const returnedToB = navigator.move("skill:a", "next");
  assert.equal(returnedToB.status, "found");
  assert.equal(returnedToB.ref, "skill:b");
  assert.equal(returnedToB.evidence.occurrenceIndex, 1);
  assert.deepEqual(returnedToB.evidence.occurrence, steppedB.occurrence);

  // Short list text, ranks, hidden-match counts, and nextPage cursor remain unchanged.
  assert.deepEqual(navigator.session.result, baseline.result);
  assert.deepEqual(navigator.session.nextPage(), baseline.nextPage());
});

test("handles filtered-out neighbors, both ends of the list, and evidence boundaries", () => {
  const entries = [
    makeEntry({
      id: "skill:first",
      name: "Archive First",
      category: "documents-and-files",
      description: "First archive tool.",
      tasks: [{ verb: "archive", object: "first file" }],
    }),
    makeEntry({
      id: "skill:hidden",
      name: "Archive Hidden",
      category: "security",
      description: "Filtered out archive tool.",
      tasks: [{ verb: "archive", object: "hidden file" }],
    }),
    makeEntry({
      id: "skill:last",
      name: "Archive Last",
      category: "documents-and-files",
      description: "Last archive tool.",
      tasks: [{ verb: "archive", object: "last file" }],
    }),
  ];

  const query = {
    text: "archive",
    filters: { category: "documents-and-files" },
    limit: 1,
  };
  const navigator = createQueryNeighborEvidenceReturn(
    { all: () => entries },
    query,
  );

  assert.equal(navigator.session.result.total, 2);
  assert.equal(navigator.session.result.hidden.total, 1);
  assert.deepEqual(
    navigator.session.result.hidden.best.map((h) => h.id),
    ["skill:hidden"],
  );

  // Both ends of the visible list return boundary without altering saved state.
  assert.deepEqual(navigator.move("skill:first", "previous"), {
    status: "boundary",
    ref: "skill:first",
    position: 1,
    total: 2,
  });
  assert.deepEqual(navigator.move("skill:last", "next"), {
    status: "boundary",
    ref: "skill:last",
    position: 2,
    total: 2,
  });

  // Filtered-out neighbor is skipped when moving and unavailable directly.
  const next = navigator.move("skill:first", "next");
  assert.equal(next.status, "found");
  assert.equal(next.ref, "skill:last");
  assert.equal(next.position, 2);

  assert.deepEqual(navigator.inspect("skill:hidden"), {
    status: "unavailable",
    total: 2,
  });
  assert.deepEqual(navigator.move("skill:hidden", "next"), {
    status: "unavailable",
    total: 2,
  });
  assert.deepEqual(navigator.moveEvidence("skill:hidden", "next"), {
    status: "unavailable",
    total: 2,
  });
  assert.deepEqual(navigator.selectOccurrence("skill:hidden", 0), {
    status: "unavailable",
    total: 2,
  });
  assert.equal(navigator.savedOccurrenceIndex("skill:hidden"), undefined);

  // Evidence boundaries on a valid result.
  const prevBoundary = navigator.moveEvidence("skill:first", "previous");
  assert.equal(prevBoundary.status, "boundary");
  assert.equal(prevBoundary.occurrenceIndex, 0);

  let current = navigator.inspect("skill:first").evidence;
  const lastIndex = current.occurrences.length - 1;
  const last = navigator.selectOccurrence("skill:first", lastIndex);
  assert.equal(last.status, "found");
  const nextBoundary = navigator.moveEvidence("skill:first", "next");
  assert.equal(nextBoundary.status, "boundary");
  assert.equal(nextBoundary.occurrenceIndex, lastIndex);

  // Out-of-range selection leaves saved position unchanged.
  assert.deepEqual(navigator.selectOccurrence("skill:first", lastIndex + 1), {
    status: "unavailable",
    total: current.occurrences.length,
  });
  assert.equal(navigator.savedOccurrenceIndex("skill:first"), lastIndex);
});

test("clears saved positions when opening a different query even if references repeat", () => {
  const entries = [
    makeEntry({
      id: "skill:a",
      name: "Archive Helper",
      category: "documents-and-files",
      description: "Archive notes and export reports.",
      tasks: [
        { verb: "archive", object: "monthly report" },
        { verb: "export", object: "report bundle" },
      ],
    }),
    makeEntry({
      id: "skill:b",
      name: "Archive Helper",
      category: "documents-and-files",
      description: "Archive logs and export alerts.",
      tasks: [
        { verb: "archive", object: "daily log" },
        { verb: "export", object: "log bundle" },
      ],
    }),
  ];

  const index = { all: () => entries };
  const navigator = createQueryNeighborEvidenceReturn(index, {
    text: "archive",
    limit: 1,
  });

  const inspectedA = navigator.inspect("skill:a");
  assert.ok(inspectedA.evidence.occurrences.length >= 2);
  navigator.selectOccurrence("skill:a", 2);
  assert.equal(navigator.savedOccurrenceIndex("skill:a"), 2);

  // Open a different query where the exact same refs appear.
  const newSession = navigator.openQuery({
    text: "export",
    limit: 1,
  });
  assert.deepEqual(
    newSession.readPage({ offset: 0, limit: 2 }).hits.map((h) => h.id),
    ["skill:a", "skill:b"],
  );
  assert.equal(navigator.savedOccurrenceIndex("skill:a"), undefined);

  const reopenedA = navigator.inspect("skill:a");
  assert.equal(reopenedA.status, "found");
  assert.equal(reopenedA.evidence.occurrenceIndex, 0);
  assert.equal(reopenedA.evidence.occurrence.word, "export");
});

test("keeps positions tied to the snapshot when the index or query object changes", () => {
  let records = [
    makeEntry({
      id: "skill:a",
      name: "Archive Alpha",
      category: "documents-and-files",
      description: "Archive alpha description.",
      tasks: [
        { verb: "archive", object: "alpha task one" },
        { verb: "archive", object: "alpha task two" },
      ],
    }),
    makeEntry({
      id: "skill:b",
      name: "Archive Beta",
      category: "documents-and-files",
      description: "Archive beta description.",
      tasks: [{ verb: "archive", object: "beta task" }],
    }),
  ];

  const index = { all: () => records };
  const query = { text: "archive", limit: 1 };
  const navigator = createQueryNeighborEvidenceReturn(index, query);

  navigator.selectOccurrence("skill:a", 2);
  const expectedLine = navigator.session.result.hits[0].line;

  // Mutate the external query object and backing array.
  query.text = "unrelated";
  records = [
    makeEntry({
      id: "skill:new",
      name: "Archive New",
      category: "documents-and-files",
      description: "Archive new description.",
    }),
  ];

  // Active snapshot keeps original hits, short list text, and saved position.
  assert.equal(navigator.session.result.hits[0].line, expectedLine);
  assert.equal(navigator.move("skill:a", "next").ref, "skill:b");
  const returned = navigator.move("skill:b", "previous");
  assert.equal(returned.status, "found");
  assert.equal(returned.ref, "skill:a");
  assert.equal(returned.evidence.occurrenceIndex, 2);
  assert.equal(returned.evidence.occurrence.word, "archive");
});

test("validates arguments strictly", () => {
  const index = {
    all: () => [
      makeEntry({
        id: "skill:a",
        name: "Archive Alpha",
        category: "documents-and-files",
        description: "Archive alpha.",
      }),
    ],
  };

  assert.throws(
    () => createQueryNeighborEvidenceReturn(null, { text: "archive" }),
    TypeError,
  );
  assert.throws(
    () => createQueryNeighborEvidenceReturn(index, null),
    TypeError,
  );

  const navigator = createQueryNeighborEvidenceReturn(index, {
    text: "archive",
  });
  assert.throws(() => navigator.move("skill:a", "sideways"), TypeError);
  assert.throws(() => navigator.moveEvidence("skill:a", "sideways"), TypeError);
  assert.throws(() => navigator.selectOccurrence("skill:a", -1), RangeError);
  assert.throws(() => navigator.selectOccurrence("skill:a", 1.5), RangeError);
  assert.throws(
    () => navigator.openQuery({ text: "archive", filters: [] }),
    TypeError,
  );
});
