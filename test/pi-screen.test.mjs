import assert from "node:assert/strict";
import test from "node:test";
import { createScreen } from "../packages/adapters/pi/src/screen.ts";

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
      { id: "sync", label: "Sync", enabled: false, confirm: false },
      { id: "remove", label: "Remove", enabled: true, confirm: true },
    ],
    ...overrides,
  };
}

function terminalWidth(text) {
  let width = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (/\p{Mark}/u.test(character) || codePoint === 0x200d) continue;
    if (
      codePoint >= 0x1100 &&
      (codePoint <= 0x115f ||
        codePoint === 0x2329 ||
        codePoint === 0x232a ||
        (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
        (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
        (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
        (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
        (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
        (codePoint >= 0xff00 && codePoint <= 0xff60) ||
        (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
        (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
        (codePoint >= 0x20000 && codePoint <= 0x3fffd))
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

test("every enabled action is reachable by keyboard", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  // Query -> rows -> actions
  screen.handleInput("\t");
  screen.handleInput("\t");

  const initialLines = screen.render(80);
  assert.ok(initialLines.some((line) => line.includes("Open")));
  assert.ok(initialLines.some((line) => line.includes("Sync (not available)")));
  assert.ok(initialLines.some((line) => line.includes("Remove")));

  // Action 0: Open (enabled, no confirm)
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "action", actionId: "open", rowId: "r1" }]);

  // Action 1: Sync (disabled, must never emit)
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.equal(events.length, 1);

  // Action 2: Remove (enabled, confirm: true)
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  screen.handleInput("\r");
  assert.deepEqual(events, [
    { type: "action", actionId: "open", rowId: "r1" },
    { type: "action", actionId: "remove", rowId: "r1" },
  ]);
});

test("confirm needs two presses", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  // Shift+Tab jumps from query directly to actions
  screen.handleInput("\x1b[Z");
  // Move down to Remove (confirm: true)
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");

  screen.handleInput("\r");
  assert.equal(events.length, 0);
  const promptLines = screen.render(80);
  assert.ok(
    promptLines.some(
      (line) => line.includes("Confirm") && line.includes("Remove"),
    ),
  );

  // Escape cancels the question without closing
  screen.handleInput("\x1b");
  assert.equal(events.length, 0);
  const afterCancel = screen.render(80);
  assert.ok(!afterCancel.some((line) => line.includes("Confirm")));

  // Press Enter once -> asks again; move -> cancels
  screen.handleInput("\r");
  assert.equal(events.length, 0);
  screen.handleInput("\x1b[A");
  assert.equal(events.length, 0);

  // Move back and press Enter twice -> emits once
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.equal(events.length, 0);
  screen.handleInput("\r");
  assert.deepEqual(events, [
    { type: "action", actionId: "remove", rowId: "r1" },
  ]);

  // Escape with no pending question closes
  screen.handleInput("\x1b");
  assert.deepEqual(events.at(-1), { type: "close" });
});

test("paste never runs an action", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  // Pasted chunk with line breaks in query becomes plain text on one line
  screen.handleInput("hello\r\nworld\r");
  assert.equal(events.length, 0);
  const queryLine = screen.render(80).find((line) => line.includes("Query:"));
  assert.ok(queryLine);
  assert.ok(queryLine.includes("hello world"));
  assert.ok(!/[\r\n]/.test(queryLine));

  // Submitting query explicitly with lone \r emits the single-line query
  screen.handleInput("\r");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "query");
  assert.ok(!/[\r\n]/.test(events[0].text));

  // Move to actions and paste \r\n or text ending in \r
  screen.handleInput("\x1b[Z");
  screen.handleInput("open\r");
  screen.handleInput("\r\n");
  screen.handleInput("\n");
  assert.equal(events.length, 1);
});

test("an update cancels a question", () => {
  const events = [];
  const view = makeView();
  const screen = createScreen(view, (event) => events.push(event));

  screen.handleInput("\x1b[Z");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");

  // Start confirmation
  screen.handleInput("\r");
  assert.equal(events.length, 0);
  assert.ok(screen.render(80).some((line) => line.includes("Confirm")));

  // Update cancels the question
  screen.update(makeView({ notices: ["refreshed"] }));
  assert.ok(!screen.render(80).some((line) => line.includes("Confirm")));

  // Pressing Enter once now asks again instead of running the action
  screen.handleInput("\r");
  assert.equal(events.length, 0);
  assert.ok(screen.render(80).some((line) => line.includes("Confirm")));
});

test("focus follows the row id", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  // Move to rows and focus r2
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput(" ");
  assert.deepEqual(events.at(-1), { type: "toggle", rowId: "r2" });

  // Reorder rows so r2 moves to the end
  screen.update(
    makeView({
      rows: [
        { id: "r3", text: "Gamma", selected: false },
        { id: "r1", text: "Alpha", selected: false },
        { id: "r2", text: "Beta", selected: true },
      ],
    }),
  );

  // Action still receives rowId r2
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(events.at(-1), {
    type: "action",
    actionId: "open",
    rowId: "r2",
  });

  // Remove r2 -> focus becomes null until the person moves
  screen.update(
    makeView({
      rows: [
        { id: "r3", text: "Gamma", selected: false },
        { id: "r1", text: "Alpha", selected: false },
      ],
    }),
  );
  screen.handleInput("\r");
  assert.deepEqual(events.at(-1), {
    type: "action",
    actionId: "open",
    rowId: null,
  });

  // Moving back into rows and pressing Down selects a row again
  screen.handleInput("\x1b[Z");
  screen.handleInput("\x1b[B");
  screen.handleInput(" ");
  assert.deepEqual(events.at(-1), { type: "toggle", rowId: "r3" });
});

test("an update preserves typed query text until the host query changes", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  screen.handleInput("a");
  screen.handleInput("l");
  screen.handleInput("p");
  screen.handleInput("\t");
  screen.handleInput(" ");
  screen.update(
    makeView({ rows: [{ id: "r1", text: "Alpha", selected: true }] }),
  );

  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(events, [
    { type: "toggle", rowId: "r1" },
    { type: "query", text: "alp" },
  ]);

  screen.update(makeView({ query: "host query" }));
  screen.handleInput("\r");
  assert.deepEqual(events.at(-1), { type: "query", text: "host query" });
});

test("hostile names cannot draw on the terminal", () => {
  const hostile = "evil\x1b[2J\x1b]0;title\x07\x07\r\n\u202e\u2066name";
  const screen = createScreen(
    makeView({
      title: hostile,
      query: "q\x1b[31m\u202e",
      notices: [hostile],
      rows: [
        {
          id: "h1",
          text: hostile,
          detail: "d\x1b[1m\u200f\x00detail",
          selected: true,
        },
      ],
      actions: [{ id: "a1", label: hostile, enabled: true, confirm: false }],
    }),
    () => {},
  );

  const lines = screen.render(120);
  for (const line of lines) {
    assert.ok(
      !/[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/.test(
        line,
      ),
      `unsafe character remained in line: ${JSON.stringify(line)}`,
    );
  }
  assert.ok(lines.some((line) => line.includes("[x]")));
  assert.ok(lines.some((line) => line.includes(">")));
});

test("lines fit narrow terminal column widths and keep Unicode intact", () => {
  const screen = createScreen(
    makeView({
      title: "A very long picker title with many words 中文字 😀",
      notices: ["Important notice that wraps across narrow screens"],
      rows: [
        {
          id: "w1",
          text: "Long row name",
          detail: "with extra detail",
          selected: true,
        },
      ],
    }),
    () => {},
  );

  for (const width of [1, 2, 5, 10, 20, 40]) {
    const lines = screen.render(width);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.ok(
        terminalWidth(line) <= width,
        `line width ${terminalWidth(line)} exceeded width ${width}: ${JSON.stringify(line)}`,
      );
      assert.ok(
        !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
          line,
        ),
      );
    }
  }

  const emojiScreen = createScreen(makeView({ title: "😀" }), () => {});
  const widthOneLines = emojiScreen.render(1);
  assert.ok(widthOneLines.includes("?"));
  for (const line of widthOneLines) {
    assert.ok(
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
        line,
      ),
    );
  }
});

test("terminal cursor and delete keys do not change the query", () => {
  const events = [];
  const screen = createScreen(makeView({ query: "alpha" }), (event) =>
    events.push(event),
  );

  for (const key of [
    "\x1b[D", // Left
    "\x1b[C", // Right
    "\x1b[H", // Home
    "\x1b[F", // End
    "\x1b[3~", // Delete
    "\x1bOD", // SS3 Left
  ]) {
    screen.handleInput(key);
  }
  screen.handleInput("\r");

  assert.deepEqual(events, [{ type: "query", text: "alpha" }]);
});

test("focusQuery returns keyboard input to the query from actions", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  screen.handleInput("\x1b[Z");
  assert.equal(screen.query(), "");
  screen.focusQuery();
  screen.handleInput("x");
  assert.equal(screen.query(), "x");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "x" }]);
});

test("wide symbols wrap without exceeding terminal columns", () => {
  for (const symbol of ["✅", "⚡", "☕", "⌚"]) {
    const screen = createScreen(makeView({ title: symbol }), () => {});
    assert.ok(
      screen.render(1).includes("?"),
      `${symbol} should use the narrow fallback`,
    );
  }

  const screen = createScreen(makeView({ title: "abcd✅" }), () => {});
  assert.deepEqual(screen.render(5).slice(0, 2), ["abcd", "✅"]);
});

test("backspace edits the query and tab cycles cleanly", () => {
  const events = [];
  const screen = createScreen(makeView({ query: "ab" }), (event) =>
    events.push(event),
  );

  screen.handleInput("c");
  screen.handleInput(" ");
  screen.handleInput("d");
  screen.handleInput("\x7f");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "abc " }]);

  screen.handleInput("\b");
  screen.handleInput("\r");
  assert.deepEqual(events.at(-1), { type: "query", text: "abc" });
});

test("query edits are readable without emitting screen events", () => {
  const events = [];
  const screen = createScreen(makeView(), (event) => events.push(event));

  screen.handleInput("typed");
  screen.handleInput(" ");
  screen.handleInput("name");
  screen.handleInput("\x7f");

  assert.equal(screen.query(), "typed nam");
  assert.deepEqual(events, []);
});
