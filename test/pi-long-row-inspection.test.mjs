import assert from "node:assert/strict";
import test from "node:test";
import { createLongRowInspection } from "../packages/adapters/pi/src/pi-long-row-inspection.ts";

function view(rows) {
  return { title: "Picker", query: "", notices: [], rows, actions: [] };
}

function row(id, text, detail = "") {
  return { id, text, detail, selected: false };
}

test("wraps long identifiers and grapheme clusters across terminal widths", () => {
  const content = `prefix-${"x".repeat(90)}-e\u0301-界-end`;
  const inspection = createLongRowInspection(
    view([row("stable", "Label", content)]),
    "stable",
  );
  const narrow = inspection.render(12);
  assert.ok(narrow.every((line) => [...line].length <= 12));
  const pages = [narrow];
  for (let i = 0; i < 8; i += 1) {
    inspection.handleInput("\x1b[6~");
    pages.push(inspection.render(12));
  }
  const pageText = pages.flat().join("\n");
  assert.ok((pageText.match(/x/g) ?? []).length >= 90);
  assert.ok(pageText.includes("e\u0301"));
  assert.ok(pageText.includes("界"));
});

test("selects by stable id when labels repeat and returns the original row id", () => {
  const events = [];
  const inspection = createLongRowInspection(
    view([
      row("same-a", "Same", "first text"),
      row("same-b", "Same", "second text"),
    ]),
    "same-b",
    (intent) => events.push(intent),
  );
  assert.ok(inspection.render(40).join("\n").includes("second text"));
  inspection.handleInput("\x1b");
  assert.deepEqual(events, [{ type: "return", rowId: "same-b" }]);
});

test("cleans control characters from the row id in the header", () => {
  const rowId = "a\x1b]0;TITLE\x07b\x1b[2J";
  const inspection = createLongRowInspection(view([]), rowId);
  const header = inspection.render(40)[0];

  assert.equal(header, "Row details · a ]0;TITLE b [2J");
  assert.doesNotMatch(header, /[\x00-\x1f\x7f-\x9f]/u);
});

test("keeps the selected text on resize and bounds line and page movement", () => {
  const longText = "first line\n" + "wide界 ".repeat(20) + "\nlast line";
  const inspection = createLongRowInspection(
    view([row("r", "Repeated", longText)]),
    "r",
  );
  const initial = inspection.render(18).join("\n");
  inspection.handleInput("\x1b[5~");
  const last = inspection.render(18).join("\n");
  assert.match(last, /Page \d+\/\d+/);
  inspection.handleInput("\x1b[5~");
  assert.equal(inspection.render(18).join("\n"), last);
  const resized = inspection.render(50).join("\n");
  assert.ok(resized.includes("last line"));
  assert.notEqual(resized, initial);
  inspection.handleInput("\x1b[H");
  assert.match(inspection.render(50).join("\n"), /Page 1\//);
  inspection.handleInput("\x1b[F");
  assert.match(inspection.render(50).join("\n"), /Page \d+\/\d+/);
});

test("moves by lines and by the rendered page size at narrow and wide widths", () => {
  for (const [width, pageSize] of [
    [30, 5],
    [60, 8],
  ]) {
    const lineCount = pageSize * 6;
    const contentLength = (lineCount - 1) * (width - 2) + 1;
    const inspection = createLongRowInspection(
      view([row("r", "x".repeat(contentLength))]),
      "r",
    );
    const status = () => inspection.render(width).join(" ");

    assert.match(status(), new RegExp(`lines 1-${pageSize} of ${lineCount}`));
    inspection.handleInput("\x1b[B");
    assert.match(
      status(),
      new RegExp(`lines 2-${pageSize + 1} of ${lineCount}`),
    );
    inspection.handleInput("\x1b[6~");
    assert.match(
      status(),
      new RegExp(`lines ${pageSize + 2}-${pageSize * 2 + 1} of ${lineCount}`),
    );
  }
});

test("wraps emoji-presentation symbols within their actual terminal width", () => {
  const inspection = createLongRowInspection(
    view([row("r", "⌚".repeat(8))]),
    "r",
  );
  const rendered = inspection.render(10);
  const detailLines = rendered.filter((line) => line.includes("⌚"));

  assert.deepEqual(detailLines, ["  ⌚⌚⌚⌚", "  ⌚⌚⌚⌚"]);
  for (const line of rendered) {
    const columns = [...line].reduce(
      (total, character) => total + (character === "⌚" ? 2 : 1),
      0,
    );
    assert.ok(columns <= 10, `${line} occupies ${columns} columns`);
  }
});

test("explains removal on refresh and never dispatches selection or parent actions", () => {
  const events = [];
  const inspection = createLongRowInspection(
    view([
      row("keep", "Keep", "detail text"),
      row("gone", "Gone", "cached detail"),
    ]),
    "gone",
    (intent) => events.push(intent),
  );
  inspection.refresh(view([row("keep", "Keep", "detail text")]));
  const rendered = inspection.render(24).join("\n");
  assert.ok(rendered.replaceAll("\n", "").includes("no longer available"));
  assert.ok(rendered.includes("cached detail"));
  for (const key of [" ", "\r", "\t", "\x1b[B", "\x1b[6~", "\x1b"])
    inspection.handleInput(key);
  assert.deepEqual(events, [{ type: "return", rowId: "gone" }]);
});
