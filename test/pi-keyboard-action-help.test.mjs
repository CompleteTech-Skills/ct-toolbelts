import assert from "node:assert/strict";
import test from "node:test";
import { createPiKeyboardHelpScreen } from "../packages/core/src/pi-keyboard-action-help.ts";

function makeView(overrides = {}) {
  return {
    title: "Tool Belts Picker",
    query: "",
    notices: [],
    rows: [
      { id: "r1", text: "Alpha", detail: "first item", selected: false },
      { id: "r2", text: "Beta", detail: "second item", selected: true },
    ],
    actions: [
      { id: "open", label: "Open", enabled: true, confirm: false },
      { id: "remove", label: "Remove", enabled: true, confirm: true },
    ],
    ...overrides,
  };
}

function sendKeys(screen, keys) {
  for (const key of keys) {
    screen.handleInput(key);
  }
}

function lineDisplayWidth(line) {
  let width = 0;
  for (const ch of line) {
    const code = ch.codePointAt(0) ?? 0;
    if (/\p{Mark}/u.test(ch) || code === 0x200d) {
      continue;
    }
    if (
      /\p{Emoji_Presentation}/u.test(ch) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xff01 && code <= 0xff60)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

test("query focus help shows query keys and omits row/action keys without editing query", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(
    makeView({ query: "alpha" }),
    (event) => events.push(event),
  );

  // Typing '?' in query focus edits the query instead of opening help.
  screen.handleInput("?");
  assert.equal(screen.isHelpOpen(), false);
  assert.equal(screen.query(), "alpha?");
  assert.deepEqual(events, []);

  // F1 opens help without changing query or emitting events.
  screen.handleInput("\x1bOP");
  assert.equal(screen.isHelpOpen(), true);
  assert.equal(screen.query(), "alpha?");
  assert.deepEqual(events, []);

  const help = screen.help();
  assert.equal(help.open, true);
  assert.equal(help.focus, "query");
  assert.equal(help.underlyingFocus, "query");
  assert.ok(
    help.items.some(
      (item) => item.keys === "Enter" && item.description.includes("Search"),
    ),
  );
  assert.ok(help.items.some((item) => item.keys === "Backspace"));
  assert.ok(
    !help.items.some((item) =>
      item.description.toLowerCase().includes("toggle focused row"),
    ),
  );
  assert.ok(
    !help.items.some((item) => item.description.toLowerCase().includes("run ")),
  );

  const rendered = screen.render(80).join("\n");
  assert.ok(rendered.includes("Keyboard help: query"));
  assert.ok(rendered.includes("Search query"));

  // Dismiss with Escape does not close the screen or alter query.
  screen.handleInput("\x1b");
  assert.equal(screen.isHelpOpen(), false);
  assert.equal(screen.query(), "alpha?");
  assert.deepEqual(events, []);
});

test("row focus help shows row keys and opens/dismisses with ? or F1 without toggling", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(makeView(), (event) =>
    events.push(event),
  );

  sendKeys(screen, ["\t", "?"]);
  assert.equal(screen.isHelpOpen(), true);
  assert.deepEqual(events, []);

  const help = screen.help();
  assert.equal(help.focus, "rows");
  assert.ok(help.items.some((item) => item.keys === "Up/Down"));
  assert.ok(
    help.items.some(
      (item) => item.keys === "Space" && item.description.includes("Toggle"),
    ),
  );
  assert.ok(
    !help.items.some((item) => item.description.includes("Search query")),
  );
  assert.ok(!help.items.some((item) => item.description.includes("Run Open")));

  // Keys pressed while help is open never toggle a row or edit query.
  sendKeys(screen, [" ", "x", "\t", "\x1b[B"]);
  assert.equal(screen.isHelpOpen(), true);
  assert.equal(screen.query(), "");
  assert.deepEqual(events, []);

  // Dismiss with Enter leaves focus on rows and emits nothing.
  screen.handleInput("\r");
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);

  // Real screen is still on rows and Space toggles r1.
  screen.handleInput(" ");
  assert.deepEqual(events, [{ type: "toggle", rowId: "r1" }]);
});

test("empty rows omit row navigation and toggle keys and explain why", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(makeView({ rows: [] }), (event) =>
    events.push(event),
  );

  sendKeys(screen, ["\t", "\x1b[11~"]);
  assert.equal(screen.isHelpOpen(), true);

  const help = screen.help();
  assert.equal(help.focus, "rows");
  assert.ok(!help.items.some((item) => item.keys === "Up/Down"));
  assert.ok(!help.items.some((item) => item.keys === "Space"));
  assert.match(help.note ?? "", /no items/i);

  const rendered = screen.render(80).join("\n");
  assert.match(rendered, /no items/i);
  assert.deepEqual(events, []);
});

test("action focus reflects enabled, confirm, disabled, and missing actions", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(
    makeView({
      actions: [
        { id: "open", label: "Open", enabled: true, confirm: false },
        { id: "export", label: "Export", enabled: false, confirm: false },
        { id: "remove", label: "Remove", enabled: true, confirm: true },
      ],
    }),
    (event) => events.push(event),
  );

  // Shift+Tab moves straight from query to actions (first action: Open).
  sendKeys(screen, ["\x1b[Z", "?"]);
  let help = screen.help();
  assert.equal(help.focus, "actions");
  assert.equal(help.focusedAction?.id, "open");
  assert.ok(help.items.some((item) => item.keys === "Up/Down"));
  assert.ok(
    help.items.some(
      (item) => item.keys === "Enter" && item.description === "Run Open",
    ),
  );
  screen.handleInput("q");
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);

  // Move to disabled action: Export.
  sendKeys(screen, ["\x1b[B", "?"]);
  help = screen.help();
  assert.equal(help.focus, "actions");
  assert.equal(help.focusedAction?.id, "export");
  assert.equal(help.focusedAction?.enabled, false);
  assert.ok(!help.items.some((item) => item.keys === "Enter"));
  assert.match(help.note ?? "", /Export.*not available/i);
  screen.handleInput("\r"); // dismisses help, never runs disabled action
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);

  // Move to confirm action: Remove.
  sendKeys(screen, ["\x1b[B", "\x1b[[A"]);
  help = screen.help();
  assert.equal(help.focusedAction?.id, "remove");
  assert.ok(
    help.items.some(
      (item) =>
        item.keys === "Enter" && item.description === "Ask to confirm Remove",
    ),
  );
  screen.handleInput("Q");
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);

  // Empty actions list omits Enter and Up/Down.
  screen.update(makeView({ actions: [] }));
  screen.handleInput("?");
  help = screen.help();
  assert.equal(help.focus, "actions");
  assert.ok(!help.items.some((item) => item.keys === "Enter"));
  assert.ok(!help.items.some((item) => item.keys === "Up/Down"));
  assert.match(help.note ?? "", /no actions/i);
});

test("single row and single action omit Up/Down movement hint", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(
    makeView({
      rows: [{ id: "only", text: "Only", selected: false }],
      actions: [{ id: "run", label: "Run", enabled: true, confirm: false }],
    }),
    (event) => events.push(event),
  );

  // Single row
  sendKeys(screen, ["\t", "?"]);
  assert.ok(!screen.help().items.some((item) => item.keys === "Up/Down"));
  assert.ok(screen.help().items.some((item) => item.keys === "Space"));
  screen.handleInput("\x1b");

  // Single action
  sendKeys(screen, ["\t", "?"]);
  assert.ok(!screen.help().items.some((item) => item.keys === "Up/Down"));
  assert.ok(screen.help().items.some((item) => item.keys === "Enter"));
  assert.deepEqual(events, []);
});

test("help keeps a pending confirmation visibly pending and never answers it", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(makeView(), (event) =>
    events.push(event),
  );

  // Focus Remove (confirm: true) and press Enter to enter confirmation prompt.
  sendKeys(screen, ["\x1b[Z", "\x1b[B", "\r"]);
  assert.ok(
    screen
      .render(80)
      .some((line) =>
        line.includes("Confirm Remove? Enter to confirm, Escape to cancel"),
      ),
  );
  assert.deepEqual(events, []);

  // Open help with F1; confirm state is shown and not answered.
  screen.handleInput("\x1bOP");
  assert.equal(screen.isHelpOpen(), true);
  const help = screen.help();
  assert.equal(help.focus, "confirm");
  assert.deepEqual(help.pendingAction, { id: "remove", label: "Remove" });
  assert.ok(
    help.items.some(
      (item) => item.keys === "Enter" && item.description === "Confirm Remove",
    ),
  );
  assert.ok(
    help.items.some(
      (item) =>
        item.keys === "Esc" && item.description === "Cancel confirmation",
    ),
  );
  assert.match(help.note ?? "", /stays pending/i);

  const helpRender = screen.render(80).join("\n");
  assert.ok(helpRender.includes("Keyboard help: confirm"));
  assert.ok(helpRender.includes("Confirm Remove"));

  // Pressing Enter while help is open only dismisses help; confirmation stays pending!
  screen.handleInput("\r");
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);
  assert.ok(
    screen
      .render(80)
      .some((line) =>
        line.includes("Confirm Remove? Enter to confirm, Escape to cancel"),
      ),
  );

  // Open help with ? and dismiss with Esc; confirmation still stays pending!
  sendKeys(screen, ["?", "\x1b"]);
  assert.equal(screen.isHelpOpen(), false);
  assert.deepEqual(events, []);
  assert.ok(
    screen
      .render(80)
      .some((line) =>
        line.includes("Confirm Remove? Enter to confirm, Escape to cancel"),
      ),
  );

  // Explicit Escape on the real screen cancels the confirmation without emitting close.
  screen.handleInput("\x1b");
  assert.deepEqual(events, []);
  assert.ok(
    !screen.render(80).some((line) => line.includes("Confirm Remove?")),
  );

  // Confirm again, open/dismiss help, then explicitly confirm on the real screen.
  sendKeys(screen, ["\r", "?", "?", "\r"]);
  assert.deepEqual(events, [
    { type: "action", actionId: "remove", rowId: "r1" },
  ]);
});

test("view replacement while help is open updates help state and clears pending confirmation", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(makeView(), (event) =>
    events.push(event),
  );

  // Start a confirmation and open help.
  sendKeys(screen, ["\x1b[Z", "\x1b[B", "\r", "\x1bOP"]);
  assert.equal(screen.isHelpOpen(), true);
  assert.equal(screen.help().focus, "confirm");

  // Replace the view while help is open.
  screen.update(
    makeView({
      title: "Replaced View",
      query: "new-query",
      focusRowId: "r2",
      rows: [{ id: "r2", text: "Only Beta", selected: true }],
      actions: [
        { id: "inspect", label: "Inspect Beta", enabled: true, confirm: false },
      ],
    }),
  );

  // Help stays open, pending confirmation is cleared, and new action is shown.
  assert.equal(screen.isHelpOpen(), true);
  const help = screen.help();
  assert.equal(help.focus, "actions");
  assert.equal(help.pendingAction, undefined);
  assert.equal(help.focusedAction?.id, "inspect");
  assert.ok(help.items.some((item) => item.description === "Run Inspect Beta"));

  const rendered = screen.render(80).join("\n");
  assert.ok(rendered.includes("Inspect Beta"));
  assert.ok(!rendered.includes("Confirm Remove"));

  // Dismiss help; real screen has new view, no pending confirmation, and focus on r2.
  screen.handleInput("\x1b");
  assert.equal(screen.isHelpOpen(), false);
  assert.equal(screen.query(), "new-query");
  assert.deepEqual(events, []);
  screen.handleInput("\r");
  assert.deepEqual(events, [
    { type: "action", actionId: "inspect", rowId: "r2" },
  ]);
});

test("narrow viewports and long labels wrap safely and sanitize ANSI escapes", () => {
  const events = [];
  const longLabel =
    "\x1b[31mInstall\x1b[0m a very long belt action label with Unicode 日本語 and 😀 details";
  const screen = createPiKeyboardHelpScreen(
    makeView({
      title: "Very Long Picker Title For Narrow Terminal Viewports",
      actions: [
        { id: "install", label: longLabel, enabled: true, confirm: true },
      ],
    }),
    (event) => events.push(event),
  );

  sendKeys(screen, ["\x1b[Z", "\r", "\x1bOP"]);
  assert.equal(screen.isHelpOpen(), true);

  for (const width of [1, 8, 12, 16, 24]) {
    const lines = screen.render(width);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.ok(
        lineDisplayWidth(line) <= width,
        `width ${width} exceeded by line ${JSON.stringify(line)} (${lineDisplayWidth(line)})`,
      );
      assert.ok(
        !line.includes("\x1b"),
        `unexpected ANSI escape in ${JSON.stringify(line)}`,
      );
    }
  }

  screen.dismissHelp();
  const closedLines = screen.render(16);
  for (const line of closedLines) {
    assert.ok(lineDisplayWidth(line) <= 16);
    assert.ok(!line.includes("\x1b"));
  }
  assert.deepEqual(events, []);
});

test("programmatic help controls and focusQuery stay synchronized", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(makeView(), (event) =>
    events.push(event),
  );

  assert.equal(screen.isHelpOpen(), false);
  screen.toggleHelp();
  assert.equal(screen.isHelpOpen(), true);
  assert.equal(screen.help().focus, "query");

  screen.dismissHelp();
  assert.equal(screen.isHelpOpen(), false);

  screen.handleInput("\t");
  screen.openHelp();
  assert.equal(screen.help().focus, "rows");

  screen.focusQuery();
  assert.equal(screen.help().focus, "query");
  screen.dismissHelp();
  screen.handleInput("hi");
  assert.equal(screen.query(), "hi");
  assert.deepEqual(events, []);
});

test("focusQuery clears a pending confirmation and advertises query keys", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(
    makeView({ query: "abc" }),
    (event) => events.push(event),
  );

  sendKeys(screen, ["\x1b[Z", "\x1b[B", "\r"]);
  assert.equal(screen.help().pendingAction?.id, "remove");

  screen.focusQuery();
  const help = screen.help();
  assert.equal(help.focus, "query");
  assert.equal(help.underlyingFocus, "query");
  assert.equal(help.pendingAction, undefined);
  assert.ok(help.items.some((item) => item.description === "Search query"));
  assert.ok(!help.items.some((item) => item.description === "Confirm Remove"));

  const closedRender = screen.render(80).join("\n");
  assert.match(closedRender, /F1: help/);
  assert.doesNotMatch(closedRender, /F1\/?\?: help \(confirm pending\)/);

  screen.handleInput("?");
  assert.equal(screen.isHelpOpen(), false);
  assert.equal(screen.query(), "abc?");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "abc?" }]);
});

test("focusQuery clears the wrapped screen confirmation before rendering", () => {
  const events = [];
  const screen = createPiKeyboardHelpScreen(
    makeView({ query: "abc" }),
    (event) => events.push(event),
  );

  sendKeys(screen, ["\x1b[Z", "\x1b[B", "\r"]);
  assert.match(
    screen.render(80).join("\n"),
    /Confirm Remove\? Enter to confirm, Escape to cancel/,
  );

  screen.focusQuery();
  const rendered = screen.render(80).join("\n");
  assert.doesNotMatch(rendered, /Confirm Remove\?/);
  assert.match(rendered, /F1: help/);

  assert.deepEqual(events, []);
  screen.handleInput("\x1b");
  assert.deepEqual(events, [{ type: "close" }]);
});
