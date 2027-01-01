import test from "node:test";
import assert from "node:assert/strict";
import {
  BELT_FIELD_LOCATION_REVIEW_ACTION,
  beltFieldLocationReviewView,
  createBeltFieldLocationReview,
  readBeltFieldLocationReviewAction,
} from "../packages/picker/src/belt-field-location-review.ts";

const fingerprint = `sha256:${"a".repeat(64)}`;

function errorsLine(prefix = "") {
  return `${prefix}items: [{"kind": tool, "server": "one", "package": "npm:@example/one@1.0.0", "tools": [{"name": "bad one", "fingerprint": "short"}]}, {"kind": tool, "server": "two", "package": "npm:@example/two@1.0.0", "tools": [{"name": "bad two", "fingerprint": "also-short"}]}]`;
}

function textFor(line) {
  return [
    "format_version: 1",
    "name: picker-location-review",
    "version: 1.0.0",
    line,
  ].join("\n");
}

function send(review, line, problem) {
  return readBeltFieldLocationReviewAction(
    {
      action: [BELT_FIELD_LOCATION_REVIEW_ACTION],
      reviewId: [review.reviewId],
      line: [line],
      problem: [String(problem)],
    },
    review,
  );
}

function columnOf(source, key, occurrence) {
  let offset = 0;
  for (let i = 0; i < occurrence; i++) {
    offset = source.indexOf(key, offset);
    assert.notEqual(offset, -1);
    if (i + 1 < occurrence) offset += key.length;
  }
  return [...source.slice(0, offset)].length + 1;
}

test("reviews quoted repeated fields and multiple errors on one source line", () => {
  const line = errorsLine();
  const review = createBeltFieldLocationReview(textFor(line), "portable");
  assert.equal(review.result.ok, false);
  assert.equal("belt" in review.result, false);
  assert.equal(review.lines.length, 1);
  assert.equal(review.lines[0].problems.length, 4);
  assert.deepEqual(
    review.lines[0].problems.map(({ field, column }) => ({ field, column })),
    [
      { field: "items[0].tools[0].name", column: columnOf(line, '"name":', 1) },
      {
        field: "items[0].tools[0].fingerprint",
        column: columnOf(line, '"fingerprint":', 1),
      },
      { field: "items[1].tools[0].name", column: columnOf(line, '"name":', 2) },
      {
        field: "items[1].tools[0].fingerprint",
        column: columnOf(line, '"fingerprint":', 2),
      },
    ],
  );
  const list = beltFieldLocationReviewView(review);
  assert.match(list.announcement, /4 belt validation problems/);
  const focused = send(review, "4", 0);
  assert.equal(focused.status, "shown");
  assert.equal(focused.review.selectedLine, 4);
  assert.match(
    JSON.stringify(beltFieldLocationReviewView(focused.review)),
    /Fix:/,
  );
  const nextError = send(focused.review, "4", 2);
  assert.equal(nextError.status, "shown");
  assert.equal(nextError.review.selectedProblem, 2);
  const back = send(nextError.review, "list", 0);
  assert.equal(back.status, "shown");
  assert.equal(back.review.selectedLine, null);
  assert.match(
    JSON.stringify(beltFieldLocationReviewView(back.review)),
    /All validation problems/,
  );
});

test("keeps diagnostics without a known column and shifts columns after a correction", () => {
  const initialLine = `items: [{"kind": tool, "server": "one", "package": "npm:@example/one@1.0.0", "tools": [{"name": "bad one", "fingerprint": "short"}, {"name": "ok_tool", "fingerprint": "${fingerprint}"}]}]`;
  const initialText = textFor(initialLine);
  const initial = createBeltFieldLocationReview(initialText, "portable");
  assert.equal(initial.result.ok, false);
  const located = initial.lines[0].problems.find(
    (problem) => problem.field === "items[0].tools[0].name",
  );
  assert.ok(located?.column);

  const missingLine = `items: [{"kind": tool, "server": "one", "package": "npm:@example/one@1.0.0", "tools": [{"name": "ok_tool"}]}]`;
  const missing = createBeltFieldLocationReview(
    textFor(missingLine),
    "portable",
  );
  const noFingerprint = missing.result.ok
    ? undefined
    : missing.result.problems.find(
        (problem) => problem.field === "items[0].tools[0].fingerprint",
      );
  assert.ok(noFingerprint);
  assert.equal(Object.hasOwn(noFingerprint, "column"), false);
  assert.ok(missing.lines[0].problems.includes(noFingerprint));

  const movedLine = `items: [{"kind": tool, "server": "one", "package": "npm:@example/one@1.0.0", "tools": [{"name": "fixed_tool", "fingerprint": "short"}, {"name": "ok_tool", "fingerprint": "${fingerprint}"}]}]`;
  const moved = createBeltFieldLocationReview(textFor(movedLine), "portable");
  assert.equal(moved.result.ok, false);
  assert.equal(
    moved.lines[0].problems[0].column,
    columnOf(movedLine, '"fingerprint":', 1),
  );
  assert.notEqual(moved.lines[0].problems[0].column, located.column);

  const correctedLine = `items: [{"kind": tool, "server": "one", "package": "npm:@example/one@1.0.0", "tools": [{"name": "fixed_tool", "fingerprint": "${fingerprint}"}, {"name": "ok_tool", "fingerprint": "${fingerprint}"}]}]`;
  const corrected = createBeltFieldLocationReview(
    textFor(correctedLine),
    "portable",
  );
  assert.equal(corrected.result.ok, true);
  assert.equal(corrected.lines.length, 0);
  assert.equal(corrected.result.belt.items.length, 1);
  assert.match(
    beltFieldLocationReviewView(corrected).announcement,
    /No validation problems/,
  );

  const shiftedLine = errorsLine("# added before items\n");
  const shifted = createBeltFieldLocationReview(
    textFor(shiftedLine),
    "portable",
  );
  assert.equal(shifted.result.ok, false);
  assert.equal(shifted.lines[0].line, 5);
  assert.equal(
    shifted.lines[0].problems[0].column,
    columnOf(shiftedLine.split("\n").at(-1), '"name":', 1),
  );
});
