import assert from "node:assert/strict";
import test from "node:test";
import { createScreen } from "../packages/adapters/pi/src/screen.ts";

function makeView(overrides = {}) {
  return {
    title: "Picker",
    query: "",
    notices: [],
    rows: [
      { id: "one", text: "First", selected: false },
      { id: "two", text: "Second", selected: false },
    ],
    actions: [
      { id: "run", label: "Run", enabled: true, confirm: false },
      { id: "remove", label: "Remove", enabled: true, confirm: true },
    ],
    ...overrides,
  };
}

test("left, right, Home and End edit before a suffix; only Enter submits", () => {
  const events = [];
  const screen = createScreen(makeView({ query: "ac" }), (event) =>
    events.push(event),
  );

  screen.handleInput("\x1b[D");
  screen.handleInput("b");
  assert.equal(screen.query(), "abc");
  screen.handleInput("\x1b[H");
  screen.handleInput("X");
  screen.handleInput("\x1b[F");
  screen.handleInput("Y");
  assert.equal(screen.query(), "XabcY");
  assert.deepEqual(events, []);

  screen.handleInput("\x1b[D");
  screen.handleInput("\x1b[3~");
  assert.equal(screen.query(), "Xabc");
  screen.handleInput("\x1b[H");
  screen.handleInput("\x7f");
  assert.equal(screen.query(), "Xabc");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "Xabc" }]);
});

test("backspace removes a joined emoji as one grapheme and delete removes wide text", () => {
  const screen = createScreen(makeView({ query: "a👩‍👩‍👧‍👦界z" }), () => {});
  screen.handleInput("\x1b[F");
  screen.handleInput("\x1b[D");
  screen.handleInput("\x7f");
  assert.equal(screen.query(), "a👩‍👩‍👧‍👦z");
  screen.handleInput("\x1b[H");
  screen.handleInput("\x1b[C");
  screen.handleInput("\x1b[3~");
  assert.equal(screen.query(), "az");
});

test("recomputes the cursor when a combining mark joins text around the caret", () => {
  const afterLetter = createScreen(makeView(), () => {});
  afterLetter.handleInput("a");
  afterLetter.handleInput("\u0301");
  assert.equal(afterLetter.query(), "a\u0301");
  afterLetter.handleInput("\x7f");
  assert.equal(afterLetter.query(), "");

  const beforeLetter = createScreen(makeView({ query: "b" }), () => {});
  beforeLetter.handleInput("\x1b[H");
  beforeLetter.handleInput("a");
  beforeLetter.handleInput("\u0301");
  beforeLetter.handleInput("X");
  assert.equal(beforeLetter.query(), "a\u0301Xb");

  const betweenLetters = createScreen(makeView({ query: "ab" }), () => {});
  betweenLetters.handleInput("\x1b[D");
  betweenLetters.handleInput("\u0301");
  betweenLetters.handleInput("X");
  assert.equal(betweenLetters.query(), "a\u0301Xb");
});

test("insertion cursor lands after a grapheme formed with following text", () => {
  const screen = createScreen(makeView({ query: "👩👩" }), () => {});
  screen.handleInput("\x1b[H");
  screen.handleInput("👩‍");
  screen.handleInput("X");
  assert.equal(screen.query(), "👩‍👩X👩");
});

test("result-only updates preserve the draft and cursor; changed host queries replace it", () => {
  const screen = createScreen(makeView({ query: "abcd" }), () => {});
  screen.handleInput("\x1b[H");
  screen.handleInput("\x1b[C");
  screen.handleInput("X");
  screen.update(makeView({ query: "abcd", notices: ["new results"] }));
  screen.handleInput("Y");
  assert.equal(screen.query(), "aXYbcd");

  screen.update(makeView({ query: "wide界query" }));
  screen.handleInput("\x1b[H");
  for (let i = 0; i < 4; i += 1) screen.handleInput("\x1b[C");
  screen.handleInput("\x1b[3~");
  assert.equal(screen.query(), "widequery");
});

test("query insertion point stays visible at narrow widths and focus still routes Enter", () => {
  const events = [];
  const screen = createScreen(makeView({ query: "abcdefghij" }), (event) =>
    events.push(event),
  );
  screen.handleInput("\x1b[H");
  for (let i = 0; i < 8; i += 1) screen.handleInput("\x1b[C");
  const narrow = screen.render(12);
  assert.ok(narrow.some((line) => line.includes("│")));

  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(events, []);
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "action", actionId: "run", rowId: "one" }]);

  screen.focusQuery();
  screen.handleInput("\r");
  assert.deepEqual(events.at(-1), { type: "query", text: "abcdefghij" });
});

test("pasted text remains plain query text and confirmation still needs two Enters", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));
  screen.handleInput("paste\r\nchunk");
  assert.equal(screen.query(), "paste chunk");
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.equal(events.length, 0);
  screen.handleInput("\r");
  assert.deepEqual(events, [
    { type: "action", actionId: "remove", rowId: "one" },
  ]);
});
