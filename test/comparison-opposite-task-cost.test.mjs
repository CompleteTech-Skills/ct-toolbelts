import assert from "node:assert/strict";
import test from "node:test";
import {
  compareOppositeTaskCost,
  oppositeTaskCostMarkdown,
} from "../experiments/comparison-opposite-task-cost.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

const jobs = [
  {
    id: "skill-to-tool-literal",
    direction: "skill-to-tool",
    wording: "literal",
    query: "literal convert",
    acceptableIds: ["skill-ok", "tool-ok"],
    oppositeIds: ["tool-wrong"],
  },
  {
    id: "tool-to-skill-paraphrased",
    direction: "tool-to-skill",
    wording: "paraphrased",
    query: "paraphrase convert",
    acceptableIds: ["tool-right", "skill-right"],
    oppositeIds: ["skill-wrong"],
  },
  {
    id: "ordinary-miss",
    direction: "skill-to-tool",
    wording: "paraphrased",
    query: "miss",
    acceptableIds: ["wanted"],
    oppositeIds: ["opposite"],
  },
  {
    id: "unrelated-only",
    direction: "tool-to-skill",
    wording: "literal",
    query: "ordinary",
    acceptableIds: ["right"],
    oppositeIds: ["wrong"],
  },
];

function search(answers) {
  return async (query) => {
    assert.ok(query in answers, `unexpected query ${query}`);
    return answers[query];
  };
}

test("compares opposite task ranks and text cost in both conversion directions", async () => {
  const index = search({
    "literal convert": {
      ids: ["noise", "tool-wrong", "noise-2", "skill-ok"],
      text: [
        " unrelated alpha",
        "opposite answer is lengthy",
        " unrelated beta",
        "correct skill",
      ].join("\n"),
    },
    "paraphrase convert": {
      ids: ["skill-wrong", "noise", "tool-right", "skill-right"],
      text: [
        "opposite response",
        "unrelated",
        "correct tool",
        "also correct",
      ].join("\n"),
    },
    miss: { ids: ["noise", "noise-2"], text: "unrelated\nmore unrelated" },
    ordinary: { ids: ["noise"], text: "unrelated" },
  });
  const plain = search({
    "literal convert": {
      ids: ["tool-ok", "tool-wrong"],
      text: "correct tool\nopposite after hit",
    },
    "paraphrase convert": {
      ids: ["noise", "tool-right", "skill-wrong"],
      text: "unrelated lead\ncorrect tool\nopposite after hit",
    },
    miss: { ids: ["opposite", "noise"], text: "wrong task\nunrelated" },
    ordinary: { ids: ["noise"], text: "unrelated" },
  });

  const report = await compareOppositeTaskCost(jobs, index, plain);
  const first = report.jobs[0];
  assert.equal(first.index.firstAcceptableRank, 4);
  assert.equal(first.index.firstOppositeRank, 2);
  assert.equal(first.index.oppositeResultsBeforeAcceptable, 1);
  assert.equal(
    first.index.estimatedOppositeTokensBeforeAcceptable,
    estimateItemSize("opposite answer is lengthy"),
  );
  assert.equal(first.plain.firstAcceptableRank, 1);
  assert.equal(first.plain.estimatedOppositeTokensBeforeAcceptable, 0);
  assert.deepEqual(first.index.unrelatedResultIds, ["noise", "noise-2"]);

  const second = report.jobs[1];
  assert.equal(second.direction, "tool-to-skill");
  assert.equal(second.wording, "paraphrased");
  assert.equal(second.index.firstOppositeRank, 1);
  assert.equal(second.index.firstAcceptableRank, 3);
  assert.equal(second.plain.firstAcceptableRank, 2);
  assert.equal(second.plain.estimatedOppositeTokensBeforeAcceptable, 0);
  assert.equal(first.indexCostlierBeforeHit, true);
  assert.equal(second.indexCostlierBeforeHit, true);
  assert.equal(report.totals.indexCostlierBeforeHit, 2);
});

test("keeps opposite-only failures separate from ordinary misses and reports index misses", async () => {
  const index = search({
    "literal convert": { ids: ["tool-wrong"], text: "opposite" },
    "paraphrase convert": { ids: ["skill-wrong"], text: "opposite" },
    miss: { ids: ["opposite", "noise"], text: "wrong task\nunrelated" },
    ordinary: { ids: ["noise"], text: "unrelated" },
  });
  const plain = search({
    "literal convert": { ids: ["tool-ok"], text: "correct" },
    "paraphrase convert": { ids: ["tool-right"], text: "correct" },
    miss: { ids: ["wanted"], text: "correct" },
    ordinary: { ids: ["noise"], text: "unrelated" },
  });
  const report = await compareOppositeTaskCost(jobs, index, plain);
  assert.equal(report.jobs[0].index.ordinaryMiss, false);
  assert.equal(report.jobs[2].index.ordinaryMiss, false);
  assert.equal(report.jobs[3].index.ordinaryMiss, true);
  assert.equal(
    report.jobs[2].index.estimatedOppositeTokensBeforeAcceptable,
    estimateItemSize("wrong task"),
  );
  assert.equal(report.jobs[2].indexMissedWhilePlainHit, true);
  assert.equal(report.totals.indexOppositeAhead, 3);
  assert.equal(report.totals.indexOrdinaryMisses, 1);
  assert.equal(report.totals.plainOrdinaryMisses, 1);
  assert.equal(report.totals.indexMissedWhilePlainHit, 3);
  const markdown = oppositeTaskCostMarkdown(report);
  assert.match(markdown, /held pending #186 and #83/);
  assert.match(markdown, /skill-to-tool-literal/);
  assert.match(markdown, /tool-to-skill-paraphrased/);
  assert.match(markdown, /Index miss, plain hit/);
});

test("rejects conflicting acceptable and opposite labels and malformed display rows", async () => {
  const conflict = {
    ...jobs[0],
    acceptableIds: ["same"],
    oppositeIds: ["same"],
  };
  await assert.rejects(
    compareOppositeTaskCost(
      [conflict],
      search({ "literal convert": { ids: [], text: "" } }),
      search({ "literal convert": { ids: [], text: "" } }),
    ),
    /both acceptable and opposite/,
  );
  await assert.rejects(
    compareOppositeTaskCost(
      [jobs[0]],
      search({ "literal convert": { ids: ["tool-wrong"], text: "" } }),
      search({ "literal convert": { ids: [], text: "" } }),
    ),
    /no displayed text/,
  );
});
