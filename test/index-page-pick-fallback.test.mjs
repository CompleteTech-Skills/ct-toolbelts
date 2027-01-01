import assert from "node:assert/strict";
import test from "node:test";
import {
  explainRankingOrder,
  rankIndexEntries,
} from "../packages/core/src/index-search.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  DEFAULT_MIN_CONFIDENCE,
  pickItem,
} from "../packages/core/src/pick-item.ts";
import {
  presentPickResult,
  readPickAlternatives,
} from "../packages/core/src/pick-result-alternatives.ts";

const JOB = "Run an audit on our release package";
const QUERY = { text: "audit", filters: { kind: "skill" }, limit: 3 };
const FILTERED_ID = "filtered-audit-tool";

function makeEntry(id, name, kind = "skill") {
  return {
    id,
    name,
    description: "Check release files offline.",
    kind: { value: kind, origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
    sources: { value: ["local"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

// Intentionally unsorted input; all visible entries tie on distinctWords (1)
// and weightSum (5), so code-unit id order determines the pages.
const ENTRIES = [
  makeEntry("audit-2-gamma", "Audit Verifier"),
  makeEntry("audit-1-beta", "Audit Summary"),
  makeEntry(FILTERED_ID, "Audit Gateway", "tool"),
  makeEntry("audit-2-alpha", "Audit Checklist"),
  makeEntry("audit-1-gamma", "Audit Verifier"),
  makeEntry("audit-2-beta", "Audit Summary"),
  makeEntry("audit-1-alpha", "Audit Checklist"),
];

const EXPECTED_FULL_ORDER = [
  "audit-1-alpha",
  "audit-1-beta",
  "audit-1-gamma",
  "audit-2-alpha",
  "audit-2-beta",
  "audit-2-gamma",
];

function makeLocalIndex(entries) {
  return {
    all: () => structuredClone(entries),
  };
}

function buildPreparedPage(hits) {
  const options = [];
  const ids = new Map();
  for (const [index, hit] of hits.entries()) {
    const optionId = `opt-${index}`;
    const entry = ENTRIES.find((item) => item.id === hit.id);
    assert.ok(entry, `missing fixture entry for ${hit.id}`);
    options.push({
      id: optionId,
      kind: entry.kind.value,
      name: entry.name,
      ...(entry.description === undefined
        ? {}
        : { description: entry.description }),
    });
    ids.set(optionId, hit.id);
  }
  return { allowed: true, job: JOB, options, ids };
}

function displayRowsFromHits(hits) {
  return hits.map(({ id, line }) => ({ id, line }));
}

function createSyntheticModel(id, handler) {
  const calls = [];
  return {
    id,
    calls,
    async ask(request, signal) {
      calls.push({
        questions: request.questions.map((q) => ({ ...q })),
        optionIds: request.options.map((o) => o.id),
      });
      return handler(request, signal, calls.length);
    },
  };
}

function usage() {
  return { inputTokens: 10, estimatedCostUsd: 0 };
}

function assertIndexFallback(result, expectedOrder, expectedRows, reason) {
  assert.equal(result.pick, null);
  assert.equal(result.confidence, null);
  assert.equal(result.basis, "index");
  assert.equal(result.reason, reason);
  assert.deepEqual(result.order, expectedOrder);
  assert.equal(result.order.includes(FILTERED_ID), false);

  const recommendation = presentPickResult(result, expectedRows);
  assert.equal(recommendation.pick, null);
  assert.equal(recommendation.confidence, null);
  assert.equal(recommendation.basis, "index");
  assert.equal(recommendation.reason, reason);
  assert.deepEqual(
    recommendation.alternatives.map((row) => row.id),
    expectedOrder,
  );
  assert.deepEqual(recommendation.alternatives, expectedRows);

  const altPage1 = readPickAlternatives(recommendation, 0, 2);
  assert.deepEqual(altPage1.rows, expectedRows.slice(0, 2));
  assert.equal(altPage1.nextOffset, 2);
  const altPage2 = readPickAlternatives(recommendation, altPage1.nextOffset, 2);
  assert.deepEqual(altPage2.rows, expectedRows.slice(2));
  assert.equal(altPage2.nextOffset, undefined);
}

test("offline index ranking produces tied scores, one filtered entry, and two equal-name pages", () => {
  const ranked = rankIndexEntries(ENTRIES, QUERY);
  assert.equal(ranked.hasText, true);
  assert.deepEqual(
    ranked.visible.map((item) => item.entry.id),
    EXPECTED_FULL_ORDER,
  );
  for (const item of ranked.visible) {
    assert.equal(item.distinctWords, 1);
    assert.equal(item.weightSum, 5);
  }
  assert.deepEqual(
    ranked.hidden.map((item) => item.entry.id),
    [FILTERED_ID],
  );
  assert.deepEqual(ranked.hidden[0].hiddenBy, ["kind"]);

  const tieCheck = explainRankingOrder(
    ENTRIES,
    QUERY,
    "audit-1-beta",
    "audit-1-alpha",
  );
  assert.ok(tieCheck);
  assert.equal(tieCheck.decidedBy, "id");
  assert.deepEqual(tieCheck.ordered, ["audit-1-alpha", "audit-1-beta"]);

  const session = startLocalQuery(makeLocalIndex(ENTRIES), QUERY);
  const page1 = session.result;
  assert.equal(page1.total, 6);
  assert.equal(page1.nextOffset, 3);
  assert.equal(page1.hidden.total, 1);
  assert.equal(page1.hidden.best[0].id, FILTERED_ID);
  assert.deepEqual(page1.hidden.best[0].hiddenBy, ["kind"]);
  assert.deepEqual(
    page1.hits.map((hit) => hit.id),
    EXPECTED_FULL_ORDER.slice(0, 3),
  );

  const page2 = session.nextPage(page1);
  assert.ok(page2);
  assert.equal(page2.total, 6);
  assert.equal(page2.nextOffset, undefined);
  assert.deepEqual(
    page2.hits.map((hit) => hit.id),
    EXPECTED_FULL_ORDER.slice(3, 6),
  );

  // Same display lines on both pages, completely disjoint identities.
  assert.deepEqual(
    page2.hits.map((hit) => hit.line),
    page1.hits.map((hit) => hit.line),
  );
  for (const hit of page2.hits) {
    assert.equal(
      page1.hits.some((first) => first.id === hit.id),
      false,
    );
  }

  // Complete index ordering remains available for comparison.
  assert.deepEqual(
    session.rankedEvidence().map((item) => item.id),
    EXPECTED_FULL_ORDER,
  );
});

test("page 1 falls back to page order and alternative IDs on low confidence, malformed answer, and interrupted final question", async () => {
  const session = startLocalQuery(makeLocalIndex(ENTRIES), QUERY);
  const fullOrderSnapshot = session.rankedEvidence().map((item) => item.id);
  const page1 = session.result;
  const page1Ids = page1.hits.map((hit) => hit.id);
  const page1Rows = displayRowsFromHits(page1.hits);
  const preparedPage1 = buildPreparedPage(page1.hits);

  // 1. Low confidence (below DEFAULT_MIN_CONFIDENCE).
  const lowConfModel = createSyntheticModel("synthetic-low-conf", () => ({
    ok: true,
    answers: [
      { type: "amount", value: "one", confidence: 0.9 },
      {
        type: "best",
        option: "opt-1",
        confidence: DEFAULT_MIN_CONFIDENCE - 0.01,
      },
    ],
    usage: usage(),
  }));
  const lowConfResult = await pickItem({
    order: page1Ids,
    prepare: async () => preparedPage1,
    model: lowConfModel,
  });
  assert.equal(lowConfModel.calls.length, 1);
  assertIndexFallback(
    lowConfResult,
    page1Ids,
    page1Rows,
    "Decision model confidence was below the minimum.",
  );

  // 2. Malformed answer on the first question.
  const malformedModel = createSyntheticModel("synthetic-malformed", () => ({
    ok: true,
    answers: [
      { type: "amount", value: "one", confidence: 1.5 },
      { type: "best", option: "opt-0", confidence: 0.9 },
    ],
    usage: usage(),
  }));
  const malformedResult = await pickItem({
    order: page1Ids,
    prepare: async () => preparedPage1,
    model: malformedModel,
  });
  assert.equal(malformedModel.calls.length, 1);
  assertIndexFallback(
    malformedResult,
    page1Ids,
    page1Rows,
    "Decision model returned an invalid answer.",
  );

  // 3. Interrupted final (fits) question.
  const controller = new AbortController();
  const interruptedModel = createSyntheticModel(
    "synthetic-interrupted",
    (_request, signal, callNumber) => {
      if (callNumber === 1) {
        return {
          ok: true,
          answers: [
            { type: "amount", value: "one", confidence: 0.91 },
            { type: "best", option: "opt-2", confidence: 0.87 },
          ],
          usage: usage(),
        };
      }
      controller.abort();
      assert.equal(signal?.aborted, true);
      return {
        ok: true,
        answers: [
          { type: "fits", option: "opt-2", fits: true, confidence: 0.95 },
        ],
        usage: usage(),
      };
    },
  );
  const interruptedResult = await pickItem({
    order: page1Ids,
    prepare: async () => preparedPage1,
    model: interruptedModel,
    signal: controller.signal,
  });
  assert.equal(interruptedModel.calls.length, 2);
  assertIndexFallback(
    interruptedResult,
    page1Ids,
    page1Rows,
    "Decision model search was cancelled.",
  );

  // Full index ordering is unchanged after all fallback runs.
  assert.deepEqual(
    session.rankedEvidence().map((item) => item.id),
    fullOrderSnapshot,
  );
  assert.deepEqual(fullOrderSnapshot, EXPECTED_FULL_ORDER);
});

test("page 2 with identical display names falls back within page 2 and resolves a valid pick only within page 2", async () => {
  const session = startLocalQuery(makeLocalIndex(ENTRIES), QUERY);
  const fullOrderSnapshot = session.rankedEvidence().map((item) => item.id);
  const page1 = session.result;
  const page2 = session.nextPage(page1);
  assert.ok(page2);

  const page1Ids = page1.hits.map((hit) => hit.id);
  const page2Ids = page2.hits.map((hit) => hit.id);
  const page2Rows = displayRowsFromHits(page2.hits);
  const preparedPage2 = buildPreparedPage(page2.hits);

  assert.deepEqual(
    page2.hits.map((hit) => hit.line),
    page1.hits.map((hit) => hit.line),
  );

  // 1. Low confidence on the final (fits) question.
  const lowFitsModel = createSyntheticModel(
    "synthetic-page2-low-fits",
    (_request, _signal, callNumber) =>
      callNumber === 1
        ? {
            ok: true,
            answers: [
              { type: "amount", value: "one", confidence: 0.88 },
              { type: "best", option: "opt-1", confidence: 0.82 },
            ],
            usage: usage(),
          }
        : {
            ok: true,
            answers: [
              {
                type: "fits",
                option: "opt-1",
                fits: true,
                confidence: DEFAULT_MIN_CONFIDENCE - 0.05,
              },
            ],
            usage: usage(),
          },
  );
  const lowFitsResult = await pickItem({
    order: page2Ids,
    prepare: async () => preparedPage2,
    model: lowFitsModel,
  });
  assert.equal(lowFitsModel.calls.length, 2);
  assertIndexFallback(
    lowFitsResult,
    page2Ids,
    page2Rows,
    "Decision model confidence was below the minimum.",
  );

  // 2. Malformed answer on the final (fits) question (mismatched option ID).
  const badFitsModel = createSyntheticModel(
    "synthetic-page2-bad-fits",
    (_request, _signal, callNumber) =>
      callNumber === 1
        ? {
            ok: true,
            answers: [
              { type: "amount", value: "one", confidence: 0.9 },
              { type: "best", option: "opt-0", confidence: 0.85 },
            ],
            usage: usage(),
          }
        : {
            ok: true,
            answers: [
              { type: "fits", option: "opt-2", fits: true, confidence: 0.9 },
            ],
            usage: usage(),
          },
  );
  const badFitsResult = await pickItem({
    order: page2Ids,
    prepare: async () => preparedPage2,
    model: badFitsModel,
  });
  assert.equal(badFitsModel.calls.length, 2);
  assertIndexFallback(
    badFitsResult,
    page2Ids,
    page2Rows,
    "Decision model returned an invalid answer.",
  );

  // 3. Interrupted final (fits) question on page 2.
  const controller = new AbortController();
  const interruptedModel = createSyntheticModel(
    "synthetic-page2-interrupted",
    (_request, _signal, callNumber) => {
      if (callNumber === 1) {
        return {
          ok: true,
          answers: [
            { type: "amount", value: "one", confidence: 0.92 },
            { type: "best", option: "opt-1", confidence: 0.84 },
          ],
          usage: usage(),
        };
      }
      controller.abort();
      throw new Error("interrupted");
    },
  );
  const interruptedResult = await pickItem({
    order: page2Ids,
    prepare: async () => preparedPage2,
    model: interruptedModel,
    signal: controller.signal,
  });
  assert.equal(interruptedModel.calls.length, 2);
  assertIndexFallback(
    interruptedResult,
    page2Ids,
    page2Rows,
    "Decision model search was cancelled.",
  );

  // 4. Cross-page ID reference (a page 1 ID sharing the same display name) is refused.
  const crossPageModel = createSyntheticModel(
    "synthetic-page2-cross-page",
    () => ({
      ok: true,
      answers: [
        { type: "amount", value: "one", confidence: 0.95 },
        { type: "best", option: page1Ids[1], confidence: 0.94 },
      ],
      usage: usage(),
    }),
  );
  const crossPageResult = await pickItem({
    order: page2Ids,
    prepare: async () => preparedPage2,
    model: crossPageModel,
  });
  assertIndexFallback(
    crossPageResult,
    page2Ids,
    page2Rows,
    "Decision model referenced an unknown option.",
  );

  // 5. Valid choice on page 2 resolves only to page 2's identity ("audit-2-beta"),
  // never page 1's identically named entry ("audit-1-beta").
  const validModel = createSyntheticModel(
    "synthetic-page2-valid",
    (_request, _signal, callNumber) =>
      callNumber === 1
        ? {
            ok: true,
            answers: [
              { type: "amount", value: "one", confidence: 0.91 },
              { type: "best", option: "opt-1", confidence: 0.78 },
            ],
            usage: usage(),
          }
        : {
            ok: true,
            answers: [
              { type: "fits", option: "opt-1", fits: true, confidence: 0.86 },
            ],
            usage: usage(),
          },
  );
  const validResult = await pickItem({
    order: page2Ids,
    prepare: async () => preparedPage2,
    model: validModel,
  });
  assert.deepEqual(validResult.pick, { kind: "item", id: "audit-2-beta" });
  assert.equal(validResult.basis, "model");
  assert.equal(validResult.confidence, 0.78);
  assert.deepEqual(validResult.order, page2Ids);

  const recommendation = presentPickResult(validResult, page2Rows);
  assert.deepEqual(recommendation.pick, {
    kind: "item",
    id: "audit-2-beta",
    line: page2Rows[1].line,
  });
  assert.equal(recommendation.basis, "model");
  assert.equal(recommendation.confidence, 0.78);
  assert.deepEqual(
    recommendation.alternatives.map((row) => row.id),
    ["audit-2-alpha", "audit-2-gamma"],
  );
  for (const id of page1Ids) {
    assert.equal(
      recommendation.alternatives.some((row) => row.id === id),
      false,
    );
  }
  assert.equal(
    recommendation.alternatives.some((row) => row.id === FILTERED_ID),
    false,
  );

  // Complete index ordering remains available and unchanged for comparison.
  assert.deepEqual(
    session.rankedEvidence().map((item) => item.id),
    fullOrderSnapshot,
  );
  assert.deepEqual(fullOrderSnapshot, EXPECTED_FULL_ORDER);
});
