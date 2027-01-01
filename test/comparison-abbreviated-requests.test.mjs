import assert from "node:assert/strict";
import test from "node:test";
import {
  ABBREVIATED_REQUEST_PAIRS,
  abbreviatedRequestsMarkdown,
  buildAbbreviatedRequestsReport,
  compareAbbreviatedRequests,
} from "../experiments/comparison-abbreviated-requests.ts";

const pairs = [
  {
    pairId: "index-loss",
    longQuery: "long index wording",
    abbreviatedQuery: "short index wording",
    acceptableIds: ["right"],
    intendedMeaning: "intended task",
  },
  {
    pairId: "plain-loss",
    longQuery: "long plain wording",
    abbreviatedQuery: "short plain wording",
    acceptableIds: ["right"],
    intendedMeaning: "intended task",
  },
  {
    pairId: "unchanged",
    longQuery: "long same wording",
    abbreviatedQuery: "short same wording",
    acceptableIds: ["right"],
    intendedMeaning: "intended task",
  },
  {
    pairId: "collision",
    longQuery: "review a pull request checklist",
    abbreviatedQuery: "PR checklist",
    acceptableIds: ["right"],
    intendedMeaning: "pull request",
    possibleMeanings: ["pull request", "public relations"],
  },
];

function search(method) {
  return async (query) => {
    const isLong = query.startsWith("long") || query.startsWith("review");
    const hit =
      method === "index"
        ? query.includes("index")
          ? isLong
          : true
        : query.includes("plain")
          ? isLong
          : true;
    return {
      ids: hit ? ["right"] : ["wrong"],
      text: `${method} result for ${query}`,
    };
  };
}

test("reports independent losses, unchanged outcomes, fixed labels, and token deltas", async () => {
  const report = await compareAbbreviatedRequests(
    pairs,
    search("index"),
    search("plain"),
  );
  assert.equal(report.comparison.missingPartners.length, 0);
  assert.deepEqual(report.totals.index.affectedPairIds.loss, ["index-loss"]);
  assert.deepEqual(report.totals.plain.affectedPairIds.loss, ["plain-loss"]);
  assert.deepEqual(report.totals.index.affectedPairIds["unchanged-hit"], [
    "plain-loss",
    "unchanged",
    "collision",
  ]);
  assert.deepEqual(report.totals.plain.affectedPairIds["unchanged-hit"], [
    "index-loss",
    "unchanged",
    "collision",
  ]);
  assert.equal(
    report.pairs.find((pair) => pair.pairId === "collision").intendedMeaning,
    "pull request",
  );
  assert.deepEqual(report.comparison.pairs[0].acceptableIds, ["right"]);
  assert.ok(Number.isInteger(report.totals.index.estimatedLongTokens));
  assert.match(abbreviatedRequestsMarkdown(report), /public relations/);
  assert.match(abbreviatedRequestsMarkdown(report), /index-loss/);
});

test("rejects absent pair data and invalid ambiguity labels", async () => {
  await assert.rejects(
    compareAbbreviatedRequests([], search("index"), search("plain")),
    /pairs must not be empty/,
  );
  await assert.rejects(
    compareAbbreviatedRequests(
      [{ ...pairs[3], possibleMeanings: ["pull request"] }],
      search("index"),
      search("plain"),
    ),
    /at least two possible meanings/,
  );
});

test("offline sample comparison is deterministic and includes ambiguous abbreviations", async () => {
  assert.ok(
    ABBREVIATED_REQUEST_PAIRS.some((pair) => pair.possibleMeanings?.length > 1),
  );
  const report = await buildAbbreviatedRequestsReport();
  const repeated = await buildAbbreviatedRequestsReport();
  assert.equal(
    abbreviatedRequestsMarkdown(report),
    abbreviatedRequestsMarkdown(repeated),
  );
  assert.equal(
    report.comparison.pairs.length,
    ABBREVIATED_REQUEST_PAIRS.length,
  );
  assert.equal(report.comparison.missingPartners.length, 0);
  assert.match(abbreviatedRequestsMarkdown(report), /HOLD pending #186, #83/);
});
