import assert from "node:assert/strict";
import test from "node:test";
import { createScreen } from "../packages/adapters/pi/src/screen.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  UNLOAD_ITEM_ACTION,
  createLoadedItemsScreen,
  loadedItemsScreenView,
  resolveLoadedItemsEvent,
} from "../packages/adapters/pi/src/loaded-items-screen.ts";

function makeWarning(overrides = {}) {
  return {
    score: "62%",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer with this much loaded.",
    note: "Estimate: the agent did not report its context size.",
    confirm: "none",
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  return {
    loaded: [
      { id: "skill:small", kind: "skill", name: "small-skill", tokens: 120 },
      {
        id: "tool:server-b:search",
        kind: "tool",
        name: "search",
        tokens: 800,
      },
      {
        id: "tool:server-a:search",
        kind: "tool",
        name: "search",
        tokens: 800,
      },
    ],
    staying: [
      {
        id: "tool:server-c:old-tool",
        kind: "tool",
        name: "old-tool",
        tokens: 450,
      },
    ],
    warning: makeWarning(),
    ...overrides,
  };
}

function terminalWidth(text) {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (/\p{Mark}/u.test(ch) || cp === 0x200d) continue;
    if (
      cp >= 0x1100 &&
      (cp <= 0x115f ||
        (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0x1f300 && cp <= 0x1faff))
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function moveToActions(screen) {
  // From query -> actions
  screen.handleInput("\x1b[Z");
}

function triggerUnloadConfirm(screen) {
  screen.handleInput("\r");
  screen.handleInput("\r");
}

test("loaded rows are sorted by size, then name and id, with retained items and warning", () => {
  const snapshot = makeSnapshot();
  const view = loadedItemsScreenView(snapshot, {
    notice: "Snapshot refreshed.",
  });

  assert.equal(view.title, "Loaded items");
  assert.deepEqual(view.notices, [
    "! Warning 62%",
    "Results may suffer with this much loaded.",
    "Estimate: the agent did not report its context size.",
    "Snapshot refreshed.",
    "Unloaded, still in context. A new session clears retained items.",
  ]);
  assert.deepEqual(
    view.rows.map((r) => r.id),
    [
      "loaded:tool:server-a:search",
      "loaded:tool:server-b:search",
      "loaded:skill:small",
      "retained:tool:server-c:old-tool",
    ],
  );
  assert.ok(view.rows[0].detail.includes("800"));
  assert.ok(view.rows[0].detail.includes("tool:server-a:search"));
  assert.ok(view.rows[1].detail.includes("tool:server-b:search"));
  assert.ok(view.rows[3].detail.includes("unloaded, still in context"));
  assert.deepEqual(view.actions, [
    { id: UNLOAD_ITEM_ACTION, label: "Unload", enabled: true, confirm: true },
    {
      id: REFRESH_LOADED_ITEMS_ACTION,
      label: "Refresh",
      enabled: true,
      confirm: false,
    },
  ]);
});

test("same-named tools from different servers stay distinct and emit exact loaded ID", () => {
  const intents = [];
  const snapshot = makeSnapshot();
  const screen = createLoadedItemsScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  const lines = screen.render(100);
  assert.ok(lines.some((line) => line.includes("tool:server-a:search")));
  assert.ok(lines.some((line) => line.includes("tool:server-b:search")));

  // Move to rows -> down once to tool:server-b:search -> actions -> confirm unload
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  triggerUnloadConfirm(screen);

  assert.deepEqual(intents, [{ type: "unload", id: "tool:server-b:search" }]);
});

test("retained row can never emit an unload intent", () => {
  const intents = [];
  const snapshot = makeSnapshot();
  const screen = createLoadedItemsScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  // Move to rows, navigate down 3 times to retained:tool:server-c:old-tool
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  triggerUnloadConfirm(screen);

  assert.deepEqual(intents, []);

  // Even a direct event carrying the retained row ID or raw ID must be refused
  assert.equal(
    resolveLoadedItemsEvent(
      {
        type: "action",
        actionId: UNLOAD_ITEM_ACTION,
        rowId: "retained:tool:server-c:old-tool",
      },
      snapshot,
    ),
    null,
  );
  assert.equal(
    resolveLoadedItemsEvent(
      {
        type: "action",
        actionId: UNLOAD_ITEM_ACTION,
        rowId: "tool:server-c:old-tool",
      },
      snapshot,
    ),
    null,
  );
});

test("refresh keeps focus on a surviving loaded identity after reorder", () => {
  const intents = [];
  const initial = makeSnapshot();
  const screen = createLoadedItemsScreen(initial, (intent) =>
    intents.push(intent),
  );

  // Focus skill:small (initially index 2)
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");

  // Refresh where skill:small grows and moves to index 0, server-a removed
  const refreshed = makeSnapshot({
    loaded: [
      { id: "skill:small", kind: "skill", name: "small-skill", tokens: 950 },
      { id: "tool:server-b:search", kind: "tool", name: "search", tokens: 400 },
    ],
  });
  screen.refresh(refreshed, "Updated.");

  screen.handleInput("\t");
  triggerUnloadConfirm(screen);
  assert.deepEqual(intents, [{ type: "unload", id: "skill:small" }]);
});

test("stale focus after refresh clears focus and never unloads a neighbor", () => {
  const intents = [];
  const initial = makeSnapshot();
  const screen = createLoadedItemsScreen(initial, (intent) =>
    intents.push(intent),
  );

  // Focus tool:server-a:search (index 0)
  screen.handleInput("\t");

  // Host moves tool:server-a:search to staying (retained)
  const refreshed = makeSnapshot({
    loaded: [
      { id: "tool:server-b:search", kind: "tool", name: "search", tokens: 800 },
      { id: "skill:small", kind: "skill", name: "small-skill", tokens: 120 },
    ],
    staying: [
      {
        id: "tool:server-a:search",
        kind: "tool",
        name: "search",
        tokens: 800,
      },
      {
        id: "tool:server-c:old-tool",
        kind: "tool",
        name: "old-tool",
        tokens: 450,
      },
    ],
  });
  screen.refresh(refreshed, "Unloaded search.");

  // Try to unload without moving focus
  screen.handleInput("\t");
  triggerUnloadConfirm(screen);
  assert.deepEqual(intents, []);

  // Moving back into rows and pressing Down focuses the first remaining row
  screen.handleInput("\x1b[Z");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  triggerUnloadConfirm(screen);
  assert.deepEqual(intents, [{ type: "unload", id: "tool:server-b:search" }]);
});

test("last removal disables unload and refresh still works", () => {
  const intents = [];
  const initial = makeSnapshot({
    loaded: [{ id: "skill:only", kind: "skill", name: "only", tokens: 100 }],
    staying: [],
  });
  const screen = createLoadedItemsScreen(initial, (intent) =>
    intents.push(intent),
  );

  moveToActions(screen);
  triggerUnloadConfirm(screen);
  assert.deepEqual(intents, [{ type: "unload", id: "skill:only" }]);

  // Host responds with no loaded items, only the retained one
  screen.refresh(
    makeSnapshot({
      loaded: [],
      staying: [{ id: "skill:only", kind: "skill", name: "only", tokens: 100 }],
      warning: makeWarning({
        score: "10%",
        level: "good",
        label: "Good",
        symbol: "+",
        message: null,
        note: null,
      }),
    }),
    "only unloaded.",
  );

  const lines = screen.render(80);
  assert.ok(lines.some((line) => line.includes("Unload (not available)")));
  assert.ok(lines.some((line) => line.includes("+ Good 10%")));

  // Attempting Unload again emits nothing
  triggerUnloadConfirm(screen);
  assert.equal(intents.length, 1);

  // Moving down to Refresh and pressing Enter emits refresh
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.deepEqual(intents, [
    { type: "unload", id: "skill:only" },
    { type: "refresh" },
  ]);
});

test("createScreen renders loaded items cleanly in a narrow terminal", () => {
  const snapshot = makeSnapshot({
    loaded: [
      {
        id: "tool:server-alpha:long_tool_name",
        kind: "tool",
        name: "long_tool_name",
        tokens: 1200,
      },
    ],
  });
  const events = [];
  const screen = createScreen(loadedItemsScreenView(snapshot), (event) =>
    events.push(event),
  );

  for (const width of [12, 20, 32]) {
    const lines = screen.render(width);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.ok(
        terminalWidth(line) <= width,
        `line exceeded width ${width}: ${JSON.stringify(line)}`,
      );
      assert.ok(
        !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
          line,
        ),
      );
    }
  }

  // Simulated keystrokes on raw createScreen: Escape closes
  screen.handleInput("\x1b");
  assert.deepEqual(resolveLoadedItemsEvent(events[0], snapshot), {
    type: "close",
  });
});

test("duplicate item IDs are rejected before rendering", () => {
  assert.throws(
    () =>
      loadedItemsScreenView(
        makeSnapshot({
          loaded: [
            { id: "dup", kind: "tool", name: "a", tokens: 10 },
            { id: "dup", kind: "tool", name: "b", tokens: 20 },
          ],
        }),
      ),
    RangeError,
  );
});

test("refresh with duplicate IDs preserves the current snapshot and view", () => {
  const initial = makeSnapshot();
  const screen = createLoadedItemsScreen(initial, () => {});
  const previousSnapshot = screen.snapshot();
  const previousView = screen.render(80);

  const invalidSnapshots = [
    makeSnapshot({
      loaded: [
        { id: "dup", kind: "tool", name: "a", tokens: 10 },
        { id: "dup", kind: "tool", name: "b", tokens: 20 },
      ],
    }),
    makeSnapshot({
      staying: [
        { id: "dup", kind: "tool", name: "a", tokens: 10 },
        { id: "dup", kind: "tool", name: "b", tokens: 20 },
      ],
    }),
  ];

  for (const invalidSnapshot of invalidSnapshots) {
    assert.throws(() => screen.refresh(invalidSnapshot), RangeError);
    assert.deepEqual(screen.snapshot(), previousSnapshot);
    assert.deepEqual(screen.render(80), previousView);
  }
});

test("snapshot returned by controller is a defensive copy", () => {
  const initial = makeSnapshot();
  const screen = createLoadedItemsScreen(initial, () => {});
  initial.loaded.pop();
  const snap = screen.snapshot();
  assert.equal(snap.loaded.length, 3);
  snap.loaded.length = 0;
  assert.equal(screen.snapshot().loaded.length, 3);
});
