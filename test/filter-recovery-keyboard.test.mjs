import assert from "node:assert/strict";
import test from "node:test";
import {
  APPLY_SUGGESTION_ACTION,
  BACK_ACTION,
  createFilterRecoveryScreen,
  filterRecoveryScreenView,
  resolveFilterRecoveryEvent,
} from "../packages/adapters/pi/src/filter-recovery-keyboard.ts";
import { createScreen } from "../packages/adapters/pi/src/screen.ts";

function makeEntry(name, options = {}) {
  return {
    id: name,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    tasks: options.tasks,
    category: options.category,
    sources: { value: ["https://example.com"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

// Each single-filter removal restores exactly 1 entry (3-way tie).
function makeTiedEntries() {
  return [
    // Matches category + kind (missing task)
    makeEntry("without-task", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "audit", object: "deps" }],
        origin: "stated",
      },
    }),
    // Matches task + kind (missing category)
    makeEntry("without-category", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
    // Matches task + category (missing kind)
    makeEntry("without-kind", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "stated",
      },
    }),
  ];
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

test("tied suggestions follow existing picker order and preserve remaining filters and search text", () => {
  const snapshot = {
    query: {
      text: "secret scan",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };

  const view = filterRecoveryScreenView(snapshot);
  assert.deepEqual(
    view.rows.map((row) => row.id),
    ["remove-filter:task", "remove-filter:category", "remove-filter:kind"],
  );
  assert.equal(view.query, "secret scan");
  assert.ok(view.rows[0].text.includes("Remove task filter (1 result)"));
  assert.ok(view.rows[1].text.includes("Remove category filter (1 result)"));
  assert.ok(view.rows[2].text.includes("Remove type filter (1 result)"));
  assert.ok(view.rows[0].detail.includes("removes task: find secrets"));
  assert.ok(view.rows[1].detail.includes("removes category: security"));
  assert.ok(view.rows[2].detail.includes("removes type: tool"));

  // Navigate to the second tied suggestion (category) via keyboard and apply
  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );
  screen.handleInput("\t"); // query -> rows (focused: task)
  screen.handleInput("\x1b[B"); // Down -> category
  screen.handleInput("\t"); // rows -> actions (focused: Remove selected filter)
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents, [
    {
      type: "apply",
      removedFilter: "category",
      query: {
        text: "secret scan",
        filters: {
          task: "find secrets",
          kind: "tool",
        },
      },
    },
  ]);

  // Move back to rows, navigate down to kind (type), then up back to category and apply kind
  screen.handleInput("\x1b[Z"); // actions -> rows
  screen.handleInput("\x1b[B"); // Down -> kind
  screen.handleInput("\x1b[A"); // Up -> category
  screen.handleInput("\x1b[B"); // Down -> kind
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents[1], {
    type: "apply",
    removedFilter: "kind",
    query: {
      text: "secret scan",
      filters: {
        task: "find secrets",
        category: "security",
      },
    },
  });
});

test("submitted query edits stay in the screen snapshot and applied intent", () => {
  const snapshot = {
    query: {
      text: "scan",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };
  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  screen.handleInput(" changed");
  screen.handleInput("\r"); // submit the edited query
  assert.equal(screen.snapshot().query.text, "scan changed");
  assert.ok(
    screen.render(100).some((line) => line.includes("Query: scan changed")),
  );

  screen.handleInput("\t"); // query -> rows
  screen.handleInput("\x1b[B"); // focus category
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents, [
    {
      type: "apply",
      removedFilter: "category",
      query: {
        text: "scan changed",
        filters: {
          task: "find secrets",
          kind: "tool",
        },
      },
    },
  ]);
});

test("embedded terminal escapes use the screen's sanitized query when applying", () => {
  const snapshot = {
    query: {
      text: "scan",
      filters: { task: "find secrets", category: "security", kind: "tool" },
    },
    entries: makeTiedEntries(),
  };
  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  screen.handleInput("a\x1b[B");
  assert.ok(screen.render(100).some((line) => line.includes("Query: scana ")));
  screen.handleInput("\t"); // query -> rows
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.equal(intents[0].query.text, "scana ");
});

test("unsubmitted query edits stay in the screen snapshot and applied intent", () => {
  const snapshot = {
    query: {
      text: "scan",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };
  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  screen.handleInput(" changed");
  assert.ok(
    screen.render(100).some((line) => line.includes("Query: scan changed")),
  );
  screen.handleInput("\t"); // leave Query without submitting
  screen.handleInput("\x1b[B"); // focus category
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.equal(screen.snapshot().query.text, "scan changed");
  assert.equal(intents[0].query.text, "scan changed");
});

test("refresh with an unchanged host query replaces pending query edits", () => {
  const snapshot = {
    query: {
      text: "scan",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };
  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  screen.handleInput(" changed");
  screen.refresh(snapshot);
  assert.ok(screen.render(100).some((line) => line.includes("Query: scan")));
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");

  assert.equal(intents[0].query.text, "scan");
});

test("single remaining choice stays focused across Up/Down and applies cleanly", () => {
  const snapshot = {
    query: {
      text: "secrets",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "belt",
      },
    },
    entries: [
      makeEntry("tool-match", {
        kind: { value: "tool", origin: "stated" },
        category: { value: "security", origin: "stated" },
        tasks: {
          value: [{ verb: "find", object: "secrets" }],
          origin: "stated",
        },
      }),
    ],
  };

  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  const lines = screen.render(100);
  assert.ok(
    lines.some((line) => line.includes("Remove type filter (1 result)")),
  );

  screen.handleInput("\t"); // query -> rows
  screen.handleInput("\x1b[A"); // Up clamps at index 0
  screen.handleInput("\x1b[B"); // Down clamps at index 0
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents, [
    {
      type: "apply",
      removedFilter: "kind",
      query: {
        text: "secrets",
        filters: {
          task: "find secrets",
          category: "security",
        },
      },
    },
  ]);
});

test("empty suggestion list disables Apply while Back and Escape return without changes", () => {
  const snapshot = {
    query: {
      text: "nonexistent",
      filters: {
        category: "other",
        kind: "belt",
      },
    },
    entries: [
      makeEntry("only-skill", {
        kind: { value: "skill", origin: "stated" },
        category: { value: "security", origin: "stated" },
      }),
    ],
  };

  const intents = [];
  const screen = createFilterRecoveryScreen(snapshot, (intent) =>
    intents.push(intent),
  );

  const lines = screen.render(100);
  assert.ok(
    lines.some((line) =>
      line.includes("No single filter removal restores results."),
    ),
  );
  assert.ok(
    lines.some((line) =>
      line.includes("Remove selected filter (not available)"),
    ),
  );
  assert.ok(lines.some((line) => line.includes("(no items)")));

  // Focus actions -> try Apply (disabled, emits nothing)
  screen.handleInput("\x1b[Z"); // query -> actions
  screen.handleInput("\r");
  assert.deepEqual(intents, []);

  // Down -> Back -> Enter emits back
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.deepEqual(intents, [{ type: "back" }]);

  // Escape also emits back without applying any filter removal
  screen.handleInput("\x1b");
  assert.deepEqual(intents, [{ type: "back" }, { type: "back" }]);
});

test("refreshed query keeps focus on surviving suggestion and applies refreshed filters and text", () => {
  const initial = {
    query: {
      text: "old search",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };

  const intents = [];
  const screen = createFilterRecoveryScreen(initial, (intent) =>
    intents.push(intent),
  );

  // Highlight category
  screen.handleInput("\t"); // query -> rows
  screen.handleInput("\x1b[B"); // Down -> category

  // Refresh query with new text and filters where category is still suggested
  screen.refresh(
    {
      query: {
        text: "new search",
        filters: {
          category: "other",
          kind: "tool",
        },
      },
      entries: [
        makeEntry("updated-tool", {
          kind: { value: "tool", origin: "stated" },
          category: { value: "security", origin: "stated" },
        }),
      ],
    },
    "Query updated.",
  );

  const lines = screen.render(100);
  assert.ok(lines.some((line) => line.includes("Query: new search")));
  assert.ok(lines.some((line) => line.includes("Query updated.")));

  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents, [
    {
      type: "apply",
      removedFilter: "category",
      query: {
        text: "new search",
        filters: {
          kind: "tool",
        },
      },
    },
  ]);
});

test("refresh always replaces the displayed and applied query text", () => {
  const initial = {
    query: {
      text: "A",
      filters: { task: "find secrets", category: "security", kind: "tool" },
    },
    entries: makeTiedEntries(),
  };
  const intents = [];
  const screen = createFilterRecoveryScreen(initial, (intent) =>
    intents.push(intent),
  );

  screen.handleInput("B");
  screen.refresh(initial); // same host query must replace the locally typed B
  screen.handleInput("C");
  screen.refresh({ ...initial, query: { ...initial.query, text: "AB" } });
  assert.ok(screen.render(100).some((line) => line.includes("Query: AB")));

  screen.handleInput("\t"); // query -> rows
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply
  assert.equal(intents[0].query.text, "AB");
});

test("refreshed query removing highlighted suggestion clears focus and prevents accidental apply", () => {
  const initial = {
    query: {
      text: "initial",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
  };

  const intents = [];
  const screen = createFilterRecoveryScreen(initial, (intent) =>
    intents.push(intent),
  );

  // Highlight task (index 0)
  screen.handleInput("\t"); // query -> rows (focused: task)

  // Refresh where only removing kind restores results
  screen.refresh({
    query: {
      text: "refreshed",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "belt",
      },
    },
    entries: [
      makeEntry("skill-match", {
        kind: { value: "skill", origin: "stated" },
        category: { value: "security", origin: "stated" },
        tasks: {
          value: [{ verb: "find", object: "secrets" }],
          origin: "stated",
        },
      }),
    ],
  });

  // Attempting to apply without moving focus emits nothing
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r");
  assert.deepEqual(intents, []);

  // Moving back into rows and pressing Down focuses the remaining suggestion (kind)
  screen.handleInput("\x1b[Z"); // actions -> rows
  screen.handleInput("\x1b[B"); // focus first row (kind)
  screen.handleInput("\t"); // rows -> actions
  screen.handleInput("\r"); // apply

  assert.deepEqual(intents, [
    {
      type: "apply",
      removedFilter: "kind",
      query: {
        text: "refreshed",
        filters: {
          task: "find secrets",
          category: "security",
        },
      },
    },
  ]);
});

test("inferred values are shown distinctly from stated values where supplied", () => {
  const snapshot = {
    query: {
      text: "audit",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
    inferred: [
      { filter: "category", value: "security", origin: "worked-out" },
      { filter: "task", value: "find secrets", origin: "stated" },
    ],
  };

  const view = filterRecoveryScreenView(snapshot);
  const categoryRow = view.rows.find(
    (row) => row.id === "remove-filter:category",
  );
  const taskRow = view.rows.find((row) => row.id === "remove-filter:task");
  const kindRow = view.rows.find((row) => row.id === "remove-filter:kind");

  assert.ok(categoryRow.detail.includes("worked out by Tool Belts"));
  assert.ok(taskRow.detail.includes("stated by the source"));
  assert.ok(!kindRow.detail.includes("worked out by Tool Belts"));
  assert.ok(!kindRow.detail.includes("stated by the source"));

  assert.ok(
    view.notices.some(
      (notice) =>
        notice.includes("category=security (worked out by Tool Belts)") &&
        notice.includes("task=find secrets (stated by the source)"),
    ),
  );
});

test("refuses unauthorized or stale events and never emits live searches", () => {
  const snapshot = {
    query: {
      text: "scan",
      filters: {
        category: "security",
        kind: "belt",
      },
    },
    entries: [
      makeEntry("skill-match", {
        kind: { value: "skill", origin: "stated" },
        category: { value: "security", origin: "stated" },
      }),
    ],
  };

  // Query and toggle events are ignored (no live search)
  assert.equal(
    resolveFilterRecoveryEvent({ type: "query", text: "new query" }, snapshot),
    null,
  );
  assert.equal(
    resolveFilterRecoveryEvent(
      { type: "toggle", rowId: "remove-filter:kind" },
      snapshot,
    ),
    null,
  );

  // Unknown actions, missing rowId, unprefixed filter, and non-suggested filter are refused
  assert.equal(
    resolveFilterRecoveryEvent(
      { type: "action", actionId: "unknown", rowId: "remove-filter:kind" },
      snapshot,
    ),
    null,
  );
  assert.equal(
    resolveFilterRecoveryEvent(
      { type: "action", actionId: APPLY_SUGGESTION_ACTION, rowId: null },
      snapshot,
    ),
    null,
  );
  assert.equal(
    resolveFilterRecoveryEvent(
      { type: "action", actionId: APPLY_SUGGESTION_ACTION, rowId: "kind" },
      snapshot,
    ),
    null,
  );
  assert.equal(
    resolveFilterRecoveryEvent(
      {
        type: "action",
        actionId: APPLY_SUGGESTION_ACTION,
        rowId: "remove-filter:category",
      },
      snapshot,
    ),
    null,
  );

  // Back works with null rowId
  assert.deepEqual(
    resolveFilterRecoveryEvent(
      { type: "action", actionId: BACK_ACTION, rowId: null },
      snapshot,
    ),
    { type: "back" },
  );
});

test("renders cleanly in narrow terminals and handles Escape on raw createScreen", () => {
  const snapshot = {
    query: {
      text: "check",
      filters: {
        task: "find secrets",
        category: "security",
        kind: "tool",
      },
    },
    entries: makeTiedEntries(),
    inferred: [{ filter: "category", value: "security", origin: "worked-out" }],
  };

  const events = [];
  const screen = createScreen(filterRecoveryScreenView(snapshot), (event) =>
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

  screen.handleInput("\x1b");
  assert.deepEqual(resolveFilterRecoveryEvent(events[0], snapshot), {
    type: "back",
  });
});

test("snapshot returned by controller is a defensive copy", () => {
  const initial = {
    query: {
      text: "scan",
      filters: {
        category: "security",
        kind: "belt",
      },
    },
    entries: makeTiedEntries(),
    inferred: [{ filter: "category", value: "security", origin: "worked-out" }],
  };

  const screen = createFilterRecoveryScreen(initial, () => {});
  initial.query.filters.category = "other";
  initial.entries.length = 0;
  initial.inferred[0].origin = "stated";

  const snap = screen.snapshot();
  assert.equal(snap.query.filters.category, "security");
  assert.equal(snap.entries.length, 3);
  assert.equal(snap.inferred[0].origin, "worked-out");

  snap.query.filters.kind = "skill";
  snap.entries.pop();
  assert.equal(screen.snapshot().query.filters.kind, "belt");
  assert.equal(screen.snapshot().entries.length, 3);
});
