import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { contrastQueryMatches } from "../packages/core/src/query-match-field-contrast.ts";
import { explainQueryTruncatedEvidence } from "../packages/core/src/query-truncated-evidence.ts";

const COMMON_NAME = "Workspace Archive Review Companion";
const COMMON_PREFIX =
  "Standardized offline dossier workflow helper for comparing archived bundle records, " +
  "verifying shared catalog headings, and summarizing routine checkpoints. ";

function makeSyntheticEntries() {
  const statedTaskEntry = {
    id: "archive-stated-task",
    name: COMMON_NAME,
    kind: { value: "skill", origin: "stated" },
    category: { value: "documents-and-files", origin: "stated" },
    description: `${COMMON_PREFIX}Supports release verification for signed bundles.`,
    tasks: {
      value: [{ verb: "sign", object: "checksums" }],
      origin: "stated",
    },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };

  const inferredUseCaseEntry = {
    id: "archive-inferred-usecase",
    name: COMMON_NAME,
    kind: { value: "skill", origin: "stated" },
    category: { value: "documents-and-files", origin: "stated" },
    description: `${COMMON_PREFIX}Use when auditing vendor handoffs.`,
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };

  return [statedTaskEntry, inferredUseCaseEntry];
}

function memoryIndex(entries) {
  return {
    all: () => entries.map((item) => structuredClone(item)),
  };
}

function collectPagedHits(session) {
  const pages = [session.result];
  let current = session.result;
  while (current.nextOffset !== undefined) {
    const next = session.nextPage(current);
    assert.ok(next !== undefined);
    pages.push(next);
    current = next;
  }
  return { pages, hits: pages.flatMap((page) => page.hits) };
}

test("recovers clipped distinguishing evidence across contrast, explanations, and paged details", () => {
  const session = startLocalQuery(memoryIndex(makeSyntheticEntries()), {
    text: "archive checksums vendor",
    limit: 1,
  });

  const { pages, hits } = collectPagedHits(session);
  assert.equal(pages.length, 2);
  assert.equal(hits.length, 2);

  // Both short lines are identical and clip out both distinguishing words.
  assert.equal(hits[0].line, hits[1].line);
  assert.ok(!hits[0].line.toLowerCase().includes("checksums"));
  assert.ok(!hits[0].line.toLowerCase().includes("vendor"));

  const explainedById = new Map();
  for (const page of pages) {
    const explained = explainQueryTruncatedEvidence(session, page);
    assert.equal(explained.explainedCount, 1);
    for (const hit of explained.hits) {
      explainedById.set(hit.id, hit);
    }
  }

  const taskDetails = session.details("archive-stated-task");
  const useCaseDetails = session.details("archive-inferred-usecase");
  assert.ok(taskDetails !== undefined);
  assert.ok(useCaseDetails !== undefined);

  // Confirm origins and that omitted words exist in full details after paging.
  assert.equal(taskDetails.tasks?.origin, "stated");
  assert.ok(
    taskDetails.tasks.value.some((task) =>
      `${task.verb} ${task.object}`.toLowerCase().includes("checksums"),
    ),
  );
  assert.equal(useCaseDetails.useCases?.origin, "worked-out");
  assert.ok(
    useCaseDetails.useCases.value.some((label) =>
      label.toLowerCase().includes("vendor"),
    ),
  );
  assert.ok(useCaseDetails.description?.toLowerCase().includes("vendor"));

  const taskExplained = explainedById.get("archive-stated-task");
  const useCaseExplained = explainedById.get("archive-inferred-usecase");
  assert.deepEqual(taskExplained.explanation?.matches, [
    { field: "task", word: "checksums", reason: "omitted-field" },
  ]);
  assert.deepEqual(useCaseExplained.explanation?.matches, [
    { field: "useCase", word: "vendor", reason: "omitted-field" },
    { field: "description", word: "vendor", reason: "clipped-description" },
  ]);

  const forward = contrastQueryMatches(
    hits,
    "archive-stated-task",
    "archive-inferred-usecase",
  );
  assert.ok(forward !== undefined);
  assert.deepEqual(forward.commonMatches, [{ field: "name", word: "archive" }]);
  assert.ok(forward.firstOnlyFields.includes("task"));
  assert.ok(!forward.firstOnlyFields.includes("useCase"));
  assert.ok(forward.secondOnlyFields.includes("useCase"));
  assert.ok(forward.secondOnlyFields.includes("description"));
  assert.deepEqual(forward.firstOnlyWords, ["checksums"]);
  assert.deepEqual(forward.secondOnlyWords, ["vendor"]);

  // Every explained missing word matches the unique words surfaced by contrast.
  assert.deepEqual(taskExplained.explanation.words, forward.firstOnlyWords);
  assert.deepEqual(useCaseExplained.explanation.words, forward.secondOnlyWords);

  // Reversing the compared IDs swaps only the unique evidence cleanly.
  const reversed = contrastQueryMatches(
    hits,
    "archive-inferred-usecase",
    "archive-stated-task",
  );
  assert.ok(reversed !== undefined);
  assert.deepEqual(reversed.commonMatches, forward.commonMatches);
  assert.deepEqual(reversed.firstOnlyFields, forward.secondOnlyFields);
  assert.deepEqual(reversed.secondOnlyFields, forward.firstOnlyFields);
  assert.deepEqual(reversed.firstOnlyWords, forward.secondOnlyWords);
  assert.deepEqual(reversed.secondOnlyWords, forward.firstOnlyWords);
});

test("filtering out one namesake leaves no cross-attribution to the remaining hit", () => {
  const session = startLocalQuery(memoryIndex(makeSyntheticEntries()), {
    text: "archive checksums vendor",
    filters: { task: "checksums" },
  });

  const { hits } = session.result;
  assert.deepEqual(
    hits.map((hit) => hit.id),
    ["archive-stated-task"],
  );

  // Cannot contrast with the filtered-out entry on this page.
  assert.equal(
    contrastQueryMatches(
      hits,
      "archive-stated-task",
      "archive-inferred-usecase",
    ),
    undefined,
  );

  const explained = explainQueryTruncatedEvidence(session);
  assert.equal(explained.explainedCount, 1);
  assert.deepEqual(explained.hits[0].explanation?.matches, [
    { field: "task", word: "checksums", reason: "omitted-field" },
  ]);
  assert.ok(!explained.hits[0].explanation.words.includes("vendor"));
  assert.ok(
    !hits[0].matched.some(
      (match) => match.field === "useCase" || match.word === "vendor",
    ),
  );

  // The full details for the remaining namesake contain no vendor evidence.
  const remainingDetails = session.details("archive-stated-task");
  assert.ok(remainingDetails !== undefined);
  assert.equal(remainingDetails.useCases, undefined);
  assert.ok(!remainingDetails.description?.toLowerCase().includes("vendor"));
});

test("produces deterministic order and evidence regardless of input entry order", () => {
  const forwardEntries = makeSyntheticEntries();
  const reverseEntries = [...forwardEntries].reverse();
  const query = { text: "archive checksums vendor" };

  const firstRun = startLocalQuery(memoryIndex(forwardEntries), query);
  const secondRun = startLocalQuery(memoryIndex(reverseEntries), query);

  assert.deepEqual(
    firstRun.result.hits.map((hit) => hit.id),
    secondRun.result.hits.map((hit) => hit.id),
  );
  assert.deepEqual(firstRun.result.hits, secondRun.result.hits);
  assert.deepEqual(
    explainQueryTruncatedEvidence(firstRun),
    explainQueryTruncatedEvidence(secondRun),
  );
  assert.deepEqual(
    contrastQueryMatches(
      firstRun.result.hits,
      "archive-stated-task",
      "archive-inferred-usecase",
    ),
    contrastQueryMatches(
      secondRun.result.hits,
      "archive-stated-task",
      "archive-inferred-usecase",
    ),
  );
});
