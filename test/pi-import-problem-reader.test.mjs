import test from "node:test";
import assert from "node:assert/strict";
import { createPiImportProblemReader } from "../packages/adapters/pi/src/import-problem-reader.ts";

function enterAction(reader, index = 0) {
  reader.handleInput("\t");
  reader.handleInput("\t");
  for (let i = 0; i < index; i += 1) reader.handleInput("\x1b[B");
  reader.handleInput("\r");
}

test("steps through source ordered problems and keeps same-line problems distinct", () => {
  const reader = createPiImportProblemReader(
    {
      status: "invalid",
      problems: [
        { line: 8, field: "items[1].commit", message: "late", fix: "late fix" },
        { line: 2, field: "items[0].name", message: "first", fix: "first fix" },
        {
          line: 2,
          field: "items[0].path",
          message: "second",
          fix: "second fix",
        },
      ],
    },
    () => {},
  );
  const view = reader.view();
  assert.deepEqual(
    view.rows.map((row) => row.text),
    [
      "Line 2 · items[0].name",
      "Line 2 · items[0].path",
      "Line 8 · items[1].commit",
    ],
  );
  assert.match(view.rows[0].detail, /first.*first fix/);
  assert.match(view.rows[1].detail, /second.*second fix/);
  assert.ok(view.actions.some((action) => action.id === "cancel-import"));
});

test("keeps long nested fields and both guidance parts together", () => {
  const field = `items[0].${"nested.".repeat(80)}commit`;
  const reader = createPiImportProblemReader(
    {
      status: "invalid",
      problems: [
        { line: 5, field, message: "Explain it", fix: "Suggested fix" },
      ],
    },
    () => {},
  );
  const row = reader.view().rows[0];
  assert.ok(row.text.includes(field));
  assert.match(row.detail, /Explain it/);
  assert.match(row.detail, /Suggested fix/);
});

test("shows a generic empty validation result and supports cancellation", () => {
  const outcomes = [];
  const reader = createPiImportProblemReader(
    { status: "invalid", problems: [] },
    (outcome) => outcomes.push(outcome),
  );
  assert.match(reader.view().notices.join(" "), /could not be validated/i);
  enterAction(reader);
  assert.deepEqual(outcomes, [{ type: "cancel" }]);
});

test("uses safe shared guidance for ordinary read failures including timeout", () => {
  const reader = createPiImportProblemReader(
    {
      status: "failed",
      reason: "timed-out",
      message: "private source text must not be shown",
    },
    () => {},
  );
  assert.match(reader.view().notices.join(" "), /Import timed out\./);
  assert.doesNotMatch(reader.view().notices.join(" "), /private source/);
});

test("replacing diagnostics with a valid preview clears them and exposes review", () => {
  const outcomes = [];
  const invalid = {
    status: "invalid",
    problems: [{ line: 1, field: "name", message: "bad", fix: "correct it" }],
  };
  const preview = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "corrected-belt",
      version: "1.0.0",
      items: [],
    },
    text: "name: corrected-belt",
    description: null,
    rows: [],
  };
  const reader = createPiImportProblemReader(invalid, (outcome) =>
    outcomes.push(outcome),
  );
  reader.replace(preview);
  assert.equal(reader.view().rows.length, 0);
  assert.doesNotMatch(JSON.stringify(reader.view()), /correct it|bad/);
  assert.match(reader.view().title, /corrected-belt/);
  enterAction(reader);
  assert.deepEqual(outcomes, [{ type: "review", preview }]);
});
