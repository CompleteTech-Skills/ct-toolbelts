import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startQueryNarrowingHistory } from "../packages/core/src/query-narrowing-history.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial = "") {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function entry(id, category, version, description) {
  return {
    id,
    name: "Archive Helper",
    description,
    version,
    kind: marked("skill"),
    category: marked(category),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

const originalEntries = [
  entry("skill:a", "documents-and-files", "1.0.0", "Manual alpha archive."),
  entry("skill:b", "documents-and-files", "1.0.0", "Manual bravo archive."),
  entry("skill:c", "documents-and-files", "1.0.0", "Manual charlie archive."),
  entry("skill:d", "security", "1.0.0", "Manual delta archive."),
];

test("detail neighbors use each retained query snapshot without changing page history", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", originalEntries);
  const history = startQueryNarrowingHistory(index, {
    text: "archive manual",
    limit: 1,
  });
  const firstPage = history.current;
  const secondPage = history.nextPage();
  assert.equal(secondPage?.offset, 1);

  const narrowed = history.query({
    text: "archive manual",
    filters: { category: "documents-and-files" },
    limit: 1,
  });
  const positionBeforeNavigation = history.position;
  const sizeBeforeNavigation = history.size;

  const acrossBoundary = narrowed.detailNeighbors.move("skill:a", "next");
  assert.equal(acrossBoundary.status, "found");
  assert.equal(acrossBoundary.ref, "skill:b");
  assert.equal(acrossBoundary.position, 2);
  assert.equal(acrossBoundary.details.version, "1.0.0");
  assert.deepEqual(
    acrossBoundary.matched.map((match) => [match.field, match.word]),
    [
      ["category", "documents-and-files"],
      ["name", "archive"],
      ["description", "archive"],
      ["description", "manual"],
    ],
  );

  const nextAcrossBoundary = narrowed.detailNeighbors.move(
    acrossBoundary.ref,
    "next",
  );
  assert.equal(nextAcrossBoundary.status, "found");
  assert.equal(nextAcrossBoundary.ref, "skill:c");
  assert.equal(nextAcrossBoundary.position, 3);
  assert.equal(nextAcrossBoundary.details.version, "1.0.0");
  assert.equal(history.position, positionBeforeNavigation);
  assert.equal(history.size, sizeBeforeNavigation);
  assert.equal(history.current.offset, 0);

  // Refreshing the index cannot replace the details or match evidence retained by either query.
  await index.refresh("saved", [
    entry(
      "skill:a",
      "documents-and-files",
      "2.0.0",
      "Manual alpha archive revised.",
    ),
    entry(
      "skill:b",
      "documents-and-files",
      "2.0.0",
      "Manual bravo archive revised.",
    ),
    entry(
      "skill:c",
      "documents-and-files",
      "2.0.0",
      "Manual charlie archive revised.",
    ),
    entry("skill:d", "security", "2.0.0", "Manual delta archive revised."),
  ]);
  const retainedAgain = narrowed.detailNeighbors.move("skill:b", "next");
  assert.equal(retainedAgain.details.version, "1.0.0");
  assert.equal(retainedAgain.details.description, "Manual charlie archive.");
  assert.deepEqual(retainedAgain.matched, nextAcrossBoundary.matched);

  // The wider query's own snapshot remains available when navigating back.
  const backToWiderPage = history.back();
  assert.equal(backToWiderPage?.offset, 1);
  const previousInWider = backToWiderPage.detailNeighbors.move(
    "skill:b",
    "previous",
  );
  assert.equal(previousInWider.status, "found");
  assert.equal(previousInWider.ref, "skill:a");
  assert.equal(previousInWider.details.version, "1.0.0");

  // Forward returns to the narrowed filter, where the wider query's security hit is unavailable.
  const forwardToNarrowed = history.forward();
  assert.equal(forwardToNarrowed.result.total, 3);
  assert.deepEqual(
    forwardToNarrowed.detailNeighbors.move("skill:d", "previous"),
    {
      status: "unavailable",
      total: 3,
    },
  );
  assert.equal(firstPage.details("skill:a")?.version, "1.0.0");
});
