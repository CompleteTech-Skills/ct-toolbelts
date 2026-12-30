import assert from "node:assert/strict";
import test from "node:test";
import { createPiSourceCoverageDetails } from "../packages/adapters/pi/src/pi-source-coverage-details.ts";

const row = (id, name, sources) => ({
  id,
  kind: "skill",
  name,
  provider: null,
  sources,
  trust: "unknown",
  scores: [],
});

function enterFocusedAction(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
}

test("shows unique, shared, local and skipped coverage across four sources", () => {
  const state = {
    state: "results",
    text: "lint",
    rows: [
      row("alpha-only", "Alpha item", ["Alpha"]),
      row("shared-ab", "Shared", ["Alpha", "Beta"]),
      row("gamma-only", "Gamma item", ["Gamma"]),
      row("delta-only", "Delta item", ["Delta"]),
      row("local", "Local", []),
    ],
    skipped: [{ source: "Epsilon", reason: "timeout", message: "timed out" }],
    selectedIds: ["gamma-only"],
  };
  const screen = createPiSourceCoverageDetails(state, () => {});
  assert.ok(screen);
  const lines = screen.render(120);
  assert.ok(
    lines.some(
      (line) => line.includes("Alpha") && line.includes("1 unique, 1 shared"),
    ),
  );
  assert.ok(
    lines.some(
      (line) => line.includes("Beta") && line.includes("0 unique, 1 shared"),
    ),
  );
  assert.ok(
    lines.some(
      (line) => line.includes("Gamma") && line.includes("1 unique, 0 shared"),
    ),
  );
  assert.ok(
    lines.some(
      (line) => line.includes("Delta") && line.includes("1 unique, 0 shared"),
    ),
  );
  assert.ok(
    lines.some((line) =>
      line.includes("Local results without source attribution"),
    ),
  );
  assert.ok(
    lines.some(
      (line) => line.includes("Skipped: Epsilon") && line.includes("Timed out"),
    ),
  );
  assert.ok(
    lines.some((line) => line.includes("do not add up to a unique total")),
  );
  assert.deepEqual(state.selectedIds, ["gamma-only"]);
});

test("opens source matches and returns exact row identity when names are equal", () => {
  const state = {
    state: "offline",
    text: "lint",
    rows: [
      row("same-id-one", "Same name", ["Alpha"]),
      row("same-id-two", "Same name", ["Alpha", "Beta"]),
    ],
    skipped: [{ source: "Gamma", reason: "offline", message: "offline" }],
    selectedIds: ["same-id-two"],
  };
  const intents = [];
  const screen = createPiSourceCoverageDetails(state, (intent) =>
    intents.push(intent),
  );
  assert.ok(screen);

  // Focus Alpha, then run Show matching results.
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
  let lines = screen.render(120);
  assert.ok(lines.some((line) => line.includes("Results from Alpha")));
  assert.ok(lines.some((line) => line.includes("same-id-one")));
  assert.ok(lines.some((line) => line.includes("same-id-two")));

  // Focus the second identical name and return its stable id.
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.deepEqual(intents, [
    { type: "return-to-result", rowId: "same-id-two" },
  ]);
  assert.deepEqual(state.selectedIds, ["same-id-two"]);

  // Escape backs out to coverage without changing the captured results.
  screen.handleInput("\x1b");
  lines = screen.render(120);
  assert.ok(lines.some((line) => line.includes("Search result sources")));
  assert.deepEqual(state.selectedIds, ["same-id-two"]);
});

test("a recovered source appears without the earlier skipped reason", () => {
  const skipped = {
    state: "results",
    text: "lint",
    rows: [row("cached", "Cached", ["Alpha"])],
    skipped: [{ source: "Beta", reason: "offline", message: "offline" }],
  };
  const recovered = {
    ...skipped,
    rows: [row("fresh", "Fresh", ["Beta"])],
    skipped: [],
  };
  const before = createPiSourceCoverageDetails(skipped, () => {})
    .render(100)
    .join("\n");
  const after = createPiSourceCoverageDetails(recovered, () => {})
    .render(100)
    .join("\n");
  assert.match(before, /Skipped: Beta/);
  assert.match(before, /Offline/);
  assert.match(after, /Beta/);
  assert.match(after, /1 unique, 0 shared/);
  assert.doesNotMatch(after, /Skipped: Beta/);
});

test("is unavailable until search results or offline rows exist", () => {
  assert.equal(
    createPiSourceCoverageDetails({ state: "loading", text: "x" }, () => {}),
    null,
  );
  assert.equal(
    createPiSourceCoverageDetails(
      { state: "error", text: "x", message: "failed" },
      () => {},
    ),
    null,
  );
});
