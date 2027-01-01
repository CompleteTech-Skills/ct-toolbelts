import assert from "node:assert/strict";
import test from "node:test";
import { createPiBracketedPasteScreen } from "../packages/adapters/pi/src/pi-bracketed-paste.ts";

function makeView(overrides = {}) {
  return {
    title: "Tool Belts Picker",
    query: "",
    notices: [],
    rows: [
      { id: "r1", text: "Alpha", detail: "first item", selected: false },
      { id: "r2", text: "Beta", detail: "second item", selected: true },
      { id: "r3", text: "Gamma", selected: false },
    ],
    actions: [
      { id: "open", label: "Open", enabled: true, confirm: false },
      { id: "remove", label: "Remove", enabled: true, confirm: true },
    ],
    ...overrides,
  };
}

function queryTextFromRender(lines) {
  const start = lines.findIndex((line) => line.includes("Query:"));
  assert.ok(start !== -1, "rendered output should contain a Query line");
  const first = lines[start].replace(/^[> ] Query: ?/, "");
  const parts = [first];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (
      /^[> ] \[[ x]\] /.test(line) ||
      line === "  (no items)" ||
      /^[> ] (Open|Remove)/.test(line) ||
      line.startsWith("Confirm ") ||
      line.startsWith("Tab: move")
    ) {
      break;
    }
    parts.push(line);
  }
  return parts.join("").replace("│", "");
}

function waitForEscapeTimeout() {
  return new Promise((resolve) => setTimeout(resolve, 40));
}

test("bracketed paste inserts Unicode and spaces into query across narrow and wide renders", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("\x1b[200~café  日本語 😀 test\x1b[201~");
  assert.equal(screen.query(), "café  日本語 😀 test");
  assert.deepEqual(events, []);

  const wide = screen.render(80);
  const narrow = screen.render(16);
  assert.ok(
    wide.some((line) => line.includes("> Query: café  日本語 😀 test")),
  );
  assert.equal(queryTextFromRender(wide), "café  日本語 😀 test");
  assert.equal(queryTextFromRender(narrow), "café  日本語 😀 test");

  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "café  日本語 😀 test" }]);
});

test("bracketed paste handles start and end delimiters split across chunks", async () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("pre");
  screen.handleInput("\x1b[");
  screen.handleInput("20");
  screen.handleInput("0~hel");
  assert.equal(screen.query(), "pre");
  assert.deepEqual(events, []);

  screen.handleInput("lo \x1b[");
  screen.handleInput("201");
  screen.handleInput("~!");
  assert.equal(screen.query(), "prehello !");
  assert.deepEqual(events, []);

  screen.handleInput("\x1b");
  await waitForEscapeTimeout();
  assert.deepEqual(events, [{ type: "close" }]);
});

test("a start marker split immediately after Escape stays inside the paste", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("\x1b");
  assert.equal(screen.hasPendingPaste(), true);
  screen.handleInput("[200~one");
  screen.handleInput("\r");
  screen.handleInput("two\x1b[201~");

  assert.equal(screen.query(), "one two");
  assert.deepEqual(events, []);
});

test("prefix text ending with Escape joins a split paste start in the next chunk", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("foo\x1b");
  assert.equal(screen.query(), "foo");
  assert.deepEqual(events, []);

  screen.handleInput("[200~bar\x1b[201~");
  assert.equal(screen.query(), "foobar");
  assert.deepEqual(events, []);
});

test("trailing Escape closes after normal text or a completed paste", async () => {
  for (const input of ["foo\x1b", "\x1b[200~hello\x1b[201~\x1b"]) {
    const events = [];
    const screen = createPiBracketedPasteScreen(makeView(), (event) =>
      events.push(event),
    );

    screen.handleInput(input);
    assert.equal(screen.hasPendingPaste(), true);
    await waitForEscapeTimeout();
    assert.equal(screen.hasPendingPaste(), false);
    assert.deepEqual(events, [{ type: "close" }]);
  }
});

test("multiple pastes and trailing Enter in one chunk work in order", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("\x1b[200~one\x1b[201~ \x1b[200~two\x1b[201~\r");
  assert.equal(screen.query(), "one two");
  assert.deepEqual(events, [{ type: "query", text: "one two" }]);
});

test("multiline paste never submits query, toggles rows, or runs highlighted actions", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  // Multiline paste in query becomes single-line spaces without submitting
  screen.handleInput("\x1b[200~alpha\r\nbeta\r\x1b[201~");
  assert.equal(screen.query(), "alpha beta ");
  assert.deepEqual(events, []);
  const wideQuery = screen.render(80).find((line) => line.includes("Query:"));
  assert.ok(wideQuery);
  assert.ok(!/[\r\n]/.test(wideQuery));

  // Move to rows, focus r2, paste multiline text and single space
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[200~line1\r\nline2\r\x1b[201~");
  screen.handleInput("\x1b[200~ \x1b[201~");
  assert.deepEqual(events, []);
  assert.equal(screen.query(), "alpha beta ");

  // Confirm row focus stayed on r2 by toggling it explicitly
  screen.handleInput(" ");
  assert.deepEqual(events, [{ type: "toggle", rowId: "r2" }]);

  // Move to actions (Open highlighted), paste multiline text
  screen.handleInput("\t");
  screen.handleInput("\x1b[200~open\r\nnow\r\x1b[201~");
  assert.deepEqual(events, [{ type: "toggle", rowId: "r2" }]);

  // Confirm prompt is cancelled by a non-empty paste without executing
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.ok(screen.render(80).some((line) => line.includes("Confirm")));
  screen.handleInput("\x1b[200~cancel\r\n\x1b[201~");
  assert.ok(!screen.render(80).some((line) => line.includes("Confirm")));
  assert.deepEqual(events, [{ type: "toggle", rowId: "r2" }]);
});

test("sanitizes ANSI and control characters inside a bracketed paste", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  screen.handleInput("\x1b[200~\x1b[31mred\x1b[0m\t\r\x7f\x1b\x1b[201~");
  assert.deepEqual(events, []);
  assert.equal(screen.query(), " red  ");
});

test("interrupted paste buffers until completion without leaking partial text", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(
    makeView({ query: "start:" }),
    (event) => events.push(event),
  );

  screen.handleInput("\x1b[200~partial\r\nstill-open");
  assert.equal(screen.hasPendingPaste(), true);
  assert.equal(screen.query(), "start:");
  assert.deepEqual(events, []);
  assert.equal(queryTextFromRender(screen.render(24)), "start:");
  assert.equal(queryTextFromRender(screen.render(80)), "start:");

  screen.handleInput(" done\x1b[201~");
  assert.equal(screen.hasPendingPaste(), false);
  assert.equal(screen.query(), "start:partial still-open done");
  assert.deepEqual(events, []);
});

test("empty paste followed by typing, backspace, and Escape behaves normally", async () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(
    makeView({ query: "ab" }),
    (event) => events.push(event),
  );

  screen.handleInput("\x1b[200~\x1b[201~");
  assert.equal(screen.hasPendingPaste(), false);
  assert.equal(screen.query(), "ab");
  assert.deepEqual(events, []);

  screen.handleInput("\x7f");
  assert.equal(screen.query(), "a");

  screen.handleInput("z");
  assert.equal(screen.query(), "az");

  screen.handleInput("\x1b");
  await waitForEscapeTimeout();
  assert.deepEqual(events, [{ type: "close" }]);
});

test("non-paste escape sequences still work after a buffered prefix", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(makeView(), (event) =>
    events.push(event),
  );

  // Split Shift+Tab moves from query to actions
  screen.handleInput("\x1b[");
  screen.handleInput("Z");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "action", actionId: "open", rowId: "r1" }]);

  // Buffered prefix followed by lone Escape closes cleanly
  screen.handleInput("\x1b[");
  screen.handleInput("\x1b");
  assert.deepEqual(events, [
    { type: "action", actionId: "open", rowId: "r1" },
    { type: "close" },
  ]);
});

test("update with focusRowId and focusQuery keep paste routing synchronized", () => {
  const events = [];
  const screen = createPiBracketedPasteScreen(
    makeView({ query: "q" }),
    (event) => events.push(event),
  );

  // update with focusRowId moves focus to actions
  screen.update(makeView({ query: "q", focusRowId: "r2" }));
  screen.handleInput("\x1b[200~ignored\r\n\x1b[201~");
  assert.equal(screen.query(), "q");
  assert.deepEqual(events, []);

  // focusQuery brings input back to query
  screen.focusQuery();
  screen.handleInput("\x1b[200~ ok\x1b[201~");
  assert.equal(screen.query(), "q ok");
  assert.deepEqual(events, []);
});
