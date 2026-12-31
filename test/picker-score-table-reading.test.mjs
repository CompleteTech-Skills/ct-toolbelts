import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { searchMissingScoreInspectionView } from "../packages/picker/src/search-missing-score-inspection.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const kit = { id: "kit", name: "Lint Kit" };
const pro = { id: "pro", name: "Lint Kit Pro" };
const archive = { source: "Archive", reason: "limit-reached", message: "Busy" };

function skill(identity, sources, scores) {
  return {
    ...identity,
    kind: "skill",
    provider: "Studio",
    trust: "Unknown",
    sources,
    scores,
  };
}

function rating(source, value, max) {
  return { source, label: "Rating", value, max };
}

const snapshots = [
  {
    title: "sources report scores in different orders, including zero",
    rows: [
      skill(
        kit,
        ["North", "South", "East"],
        [
          rating("North", 4, 5),
          rating("South", 82, 100),
          { source: "East", label: "Votes", value: 0 },
        ],
      ),
      skill(
        pro,
        ["North", "South", "East"],
        [
          { source: "East", label: "Votes", value: 12 },
          rating("South", 91, 100),
          rating("North", 3, 5),
        ],
      ),
    ],
    skipped: [archive],
    reasons: ["Archive: Rate limit reached"],
    lines: {
      kit: ["North: Rating 4 / 5", "South: Rating 82 / 100", "East: Votes 0"],
      pro: ["East: Votes 12", "South: Rating 91 / 100", "North: Rating 3 / 5"],
    },
    measures: [
      ["North: Rating", "4 / 5", "3 / 5"],
      ["South: Rating", "82 / 100", "91 / 100"],
      ["East: Votes", "0", "12"],
    ],
  },
  {
    title: "ratings exchange sources, results reverse and East drops out",
    rows: [
      skill(
        pro,
        ["North", "South"],
        [rating("South", 3, 5), rating("North", 91, 100)],
      ),
      skill(
        kit,
        ["North", "South"],
        [rating("North", 82, 100), rating("South", 4, 5)],
      ),
    ],
    skipped: [archive, { source: "East", reason: "timeout", message: "Late" }],
    reasons: ["Archive: Rate limit reached", "East: Timed out"],
    lines: {
      pro: ["South: Rating 3 / 5", "North: Rating 91 / 100"],
      kit: ["North: Rating 82 / 100", "South: Rating 4 / 5"],
    },
    measures: [
      ["South: Rating", "3 / 5", "4 / 5"],
      ["North: Rating", "91 / 100", "82 / 100"],
    ],
  },
  {
    title: "East lists both results without scores while North is offline",
    rows: [
      skill(pro, ["East", "South"], [rating("South", 3, 5)]),
      skill(kit, ["South", "East"], [rating("South", 4, 5)]),
    ],
    skipped: [
      archive,
      { source: "North", reason: "offline", message: "Unavailable" },
    ],
    reasons: ["Archive: Rate limit reached", "North: Offline"],
    lines: {
      pro: ["South: Rating 3 / 5"],
      kit: ["South: Rating 4 / 5"],
    },
    measures: [["South: Rating", "3 / 5", "4 / 5"]],
    missing: ["East: Listed this item without a score."],
  },
];

// Hidden rows or headers can disappear from the audit while retaining their text.
function checkExposed(node) {
  if (typeof node === "string") return;
  assert.equal(node.attrs.hidden, undefined);
  assert.equal(node.attrs.inert, undefined);
  assert.notEqual(node.attrs["aria-hidden"]?.trim().toLowerCase(), "true");
  node.children.forEach(checkExposed);
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function labelled(nodes, label) {
  const matches = nodes.filter((node) => node.attrs?.["aria-label"] === label);
  assert.equal(matches.length, 1, label);
  return matches[0];
}

function checkSkipped(nodes, reasons) {
  const skipped = labelled(nodes, "Skipped sources");
  checkExposed(skipped);
  const list = skipped.children.find((node) => node.tag === "ul");
  assert.deepEqual(list.children.map(text), reasons);
}

function checkSearch(state, { lines, reasons }) {
  const view = searchView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  checkSkipped(view.body, reasons);
  const results = view.body.find((node) => node.attrs.id === "search-results");
  checkExposed(results);
  assert.equal(results.children.length, state.rows.length);
  const controls = results.children.map((item, index) => {
    const row = state.rows[index];
    assert.deepEqual(
      item.children.map((node) => node.tag),
      ["h3", "dl", "ul", "div"],
    );
    const [heading, details, scores, action] = item.children;
    const [box, label] = action.children;
    assert.equal(text(heading), row.name);
    assert.equal(box.tag, "input");
    assert.equal(box.attrs.type, "checkbox");
    assert.equal(box.attrs.name, "item");
    assert.equal(box.attrs.form, "pick-items-form");
    assert.equal(box.attrs.value, row.id);
    assert.equal(box.attrs.checked, row.id === kit.id ? true : undefined);
    assert.equal(label.attrs.for, box.attrs.id);

    // A valid reference to the other result's list would pass the generic audit.
    assert.deepEqual(box.attrs["aria-describedby"].split(/\s+/), [
      details.attrs.id,
      scores.attrs.id,
    ]);
    assert.equal(scores.attrs["aria-label"], undefined);
    assert.equal(scores.attrs["aria-labelledby"], undefined);
    const sources = details.children.findIndex(
      (node) => text(node) === "Sources",
    );
    assert.notEqual(sources, -1);
    assert.equal(text(details.children[sources + 1]), row.sources.join(", "));
    assert.deepEqual(scores.children.map(text), lines[row.id]);
    return box;
  });

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.map(({ id, label }) => [id, label]),
    [
      ["search-text", "Search"],
      [null, "Search"],
      ...controls.map((box, i) => [
        box.attrs.id,
        `Select ${state.rows[i].name}`,
      ]),
      ["pick-items-submit", "Choose selected"],
    ],
  );
  const picks = readPicks(
    { item: controls.map((box) => box.attrs.value) },
    state.rows,
  );
  assert.deepEqual(picks, { ok: true, ids: state.rows.map((row) => row.id) });
  return picks.ids;
}

function checkComparison(state, { lines, measures, reasons, missing = [] }) {
  const view = searchMissingScoreInspectionView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
  const table = labelled(view.body, "Comparable scores");
  assert.equal(table.tag, "table");
  checkExposed(table);
  const [head, body] = table.children;
  assert.deepEqual([head.tag, body.tag], ["thead", "tbody"]);
  const headers = head.children[0].children;
  assert.deepEqual(
    headers.map((cell) => [cell.tag, text(cell)]),
    [
      ["th", "Measure"],
      ...state.rows.map((row) => ["th", `${row.name} (${row.id})`]),
    ],
  );
  assert.deepEqual(
    body.children.map((row) => {
      assert.deepEqual(
        row.children.map((cell) => cell.tag),
        ["th", "td", "td"],
      );
      return row.children.map(text);
    }),
    measures,
  );

  const coverage = labelled(view.body, "Published score coverage");
  checkSkipped(coverage.children, reasons);
  const metadata = labelled(view.body, "Missing metadata details");
  checkExposed(metadata);
  checkSkipped(metadata.children, reasons);
  const list = metadata.children.find((node) => node.tag === "ol");
  assert.deepEqual(
    list.children.map((item) => {
      const notes = item.children.find((node) => node.tag === "ul");
      const recorded = item.children.find((node) => node.tag === "div");
      const scores = labelled(recorded.children, "Scores");
      return [
        text(item.children[0]),
        notes?.children.map(text) ?? [],
        scores.children.map(text),
      ];
    }),
    state.rows.map((row) => [row.name, missing, lines[row.id]]),
  );
}

for (const snapshot of snapshots) {
  test(`Site score reading order when ${snapshot.title}`, () => {
    const state = {
      state: "results",
      text: "lint",
      rows: snapshot.rows,
      skipped: snapshot.skipped,
      selectedIds: [kit.id],
    };
    const selectedIds = checkSearch(state, snapshot);
    checkComparison({ ...state, selectedIds }, snapshot);
  });
}
