import assert from "node:assert/strict";
import test from "node:test";
import { createScreen } from "../packages/adapters/pi/src/screen.ts";
import { createSearchSelectionScreen } from "../packages/adapters/pi/src/search-selection-screen.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";

function makeSnapshot({ text = "checks", rows = [], skipped = [] } = {}) {
  const itemRows = rows.filter((row) => row.kind !== "belt");
  const sourceNames = [
    ...new Set(itemRows.flatMap((row) => row.sources ?? ["skills.sh"])),
  ];
  const found = sourceNames.map((source) => ({
    source,
    more: false,
    results: itemRows.map((row) => ({
      source,
      name: row.name,
      listingUrl: `https://${source}/example/${encodeURIComponent(row.id)}`,
      repo: `github.com/example-org/repo-${encodeURIComponent(row.id)}`,
      path: `skills/${encodeURIComponent(row.id)}`,
      scores: row.scores ?? [],
    })),
  }));
  const combined = combineSearchResults({
    found,
    skipped,
  });
  const snapshot = buildSearchSelection({
    text,
    combined,
    respondingSources: found.length,
    trustLabels: Object.fromEntries(
      rows
        .filter((row) => row.trust)
        .map((row, index) => [combined.results[index]?.id, row.trust]),
    ),
  });
  return snapshot;
}

function makeRow(name, id, overrides = {}) {
  return {
    id,
    name,
    kind: "skill",
    provider: "example-org",
    sources: ["skills.sh", "skillsmp"],
    trust: "Caller checked",
    scores: [{ source: "skills.sh", label: "Stars", value: 9, max: 10 }],
    ...overrides,
  };
}

function snapshotWithRows(rows, skipped = []) {
  const snapshot = makeSnapshot({ rows, skipped });
  return snapshot;
}

function pressPreview(screen) {
  screen.handleInput("\t");
  screen.handleInput("\r");
}

test("renders result details and partial source reasons through the real Pi screen", () => {
  const snapshot = snapshotWithRows(
    [
      makeRow("Link checker", "same-name-a"),
      makeRow("Link checker", "same-name-b"),
    ],
    [
      {
        source: "agentskill.sh",
        reason: "limit-reached",
        message: "Rate limit reached.",
      },
    ],
  );
  const events = [];
  const { screen } = createSearchSelectionScreen(snapshot, (event) =>
    events.push(event),
  );
  const lines = screen.render(28).join("\n");
  const unfolded = lines.replaceAll("\n", "");

  assert.match(unfolded, /agentskill\.sh: Rate limit reached/);
  assert.match(unfolded, /Provider: example-org/);
  assert.match(unfolded, /Sources: skills\.sh, skillsmp/);
  assert.match(unfolded, /Trust: Caller checked/);
  assert.match(unfolded, /Score: skills\.sh Stars 9 \/ 10/);
  assert.equal(screen.render(28).length > 8, true);
  assert.equal(events.length, 0);
});

test("toggles multiple same-name results by id and returns the selection contract", () => {
  const snapshot = snapshotWithRows([
    makeRow("Duplicate", "item-a"),
    makeRow("Duplicate", "item-b"),
  ]);
  const events = [];
  const { screen } = createSearchSelectionScreen(snapshot, (event) =>
    events.push(event),
  );

  screen.handleInput("\t");
  screen.handleInput(" ");
  screen.handleInput("\x1b[B");
  screen.handleInput(" ");
  pressPreview(screen);

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "preview");
  assert.equal(events[0].snapshot, snapshot);
  assert.deepEqual(events[0].values, {
    action: ["pick-items"],
    item: [snapshot.rows[0].id, snapshot.rows[1].id],
  });
});

test("selecting a belt returns the whole-belt selection identity", () => {
  const base = snapshotWithRows([]);
  const belt = {
    id: "belt-full",
    kind: "belt",
    name: "Complete checks",
    provider: "Example team",
    sources: ["saved-belts"],
    trust: "Trust not known",
    scores: [],
  };
  const snapshot = {
    ...base,
    rows: [belt],
    state: { state: "results", text: "checks", rows: [belt], skipped: [] },
  };
  const events = [];
  const { screen } = createSearchSelectionScreen(snapshot, (event) =>
    events.push(event),
  );

  screen.handleInput("\t");
  screen.handleInput(" ");
  pressPreview(screen);

  assert.deepEqual(events[0].values, {
    action: ["view-belt"],
    belt: ["belt-full"],
  });
});

test("empty results show a helpful empty state and Escape cancels", () => {
  const events = [];
  const { screen } = createSearchSelectionScreen(
    snapshotWithRows(
      [],
      [
        {
          source: "skills.sh",
          reason: "offline",
          message: "Source is offline.",
        },
      ],
    ),
    (event) => events.push(event),
  );

  assert.match(screen.render(20).join("\n"), /no items/);
  screen.handleInput("\x1b");
  assert.deepEqual(events, [{ type: "close" }]);
});

test("refresh preserves surviving selections and row focus, drops missing selections", () => {
  const first = snapshotWithRows([
    makeRow("First", "first"),
    makeRow("Second", "second"),
    makeRow("Third", "third"),
  ]);
  const events = [];
  const adapter = createSearchSelectionScreen(first, (event) =>
    events.push(event),
  );
  const { screen } = adapter;
  screen.handleInput("\t");
  screen.handleInput(" ");
  screen.handleInput("\x1b[B");
  screen.handleInput(" ");

  const refreshed = snapshotWithRows([
    makeRow("Third", "third"),
    makeRow("Second", "second"),
  ]);
  adapter.update(refreshed);
  const view = screen.render(80).join("\n");
  assert.match(view, /> \[x\] Second/);
  assert.doesNotMatch(view, /\[x\] First/);

  pressPreview(screen);
  assert.deepEqual(events[0].values.item, [
    refreshed.rows.find((row) => row.name === "Second").id,
  ]);
});

test("screen emits query refresh events and keeps the host search contract", () => {
  const events = [];
  const { screen } = createSearchSelectionScreen(
    snapshotWithRows([makeRow("One", "one")]),
    (event) => events.push(event),
  );
  screen.handleInput("narrow query");
  screen.handleInput("\r");
  assert.deepEqual(events, [{ type: "query", text: "checksnarrow query" }]);
});
