import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionProviderHandoff,
  pickerSelectionProviderHandoffView,
} from "../packages/picker/src/picker-selection-provider-handoff.ts";

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Same helper",
    provider: "Provider A",
    sources: ["catalog"],
    trust: "Reviewed",
    scores: [],
    ...overrides,
  };
}

function results(rows, selectedIds = [], overrides = {}) {
  return {
    state: "results",
    text: "helper",
    rows,
    skipped: [],
    selectedIds,
    ...overrides,
  };
}

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("");
}

test("matches same-named selections by stable ID and reports exchanged provider labels", () => {
  const previous = results(
    [
      row("skill-one", { provider: "Provider A" }),
      row("skill-two", { provider: "Provider B" }),
    ],
    ["skill-one", "skill-two"],
  );
  const current = results([
    row("skill-one", { provider: "Provider B" }),
    row("skill-two", { provider: "Provider A" }),
  ]);
  const result = pickerSelectionProviderHandoffView({ previous, current });

  assert.deepEqual(
    result.summary.changed.map((item) => item.id),
    ["skill-one", "skill-two"],
  );
  assert.deepEqual(
    result.summary.changed.map((item) => [
      item.previousProvider,
      item.currentProvider,
    ]),
    [
      ["Provider A", "Provider B"],
      ["Provider B", "Provider A"],
    ],
  );
  assert.deepEqual(
    result.summary.changed.map((item) => item.previousTrust),
    ["Reviewed", "Reviewed"],
  );
  assert.deepEqual(
    result.summary.changed.map((item) => item.currentTrust),
    ["Reviewed", "Reviewed"],
  );
  assert.equal(result.summary.changed[0].previousSources.join(","), "catalog");
  assert.equal(result.summary.changed[0].currentSources.join(","), "catalog");
  const renderedText = textOf(result.view.body);
  assert.match(
    renderedText,
    /Previous provider: Provider A; current provider: Provider B/,
  );
  assert.match(
    result.view.announcement,
    /2 selected results now name a different provider/,
  );
  const providerAnnouncement = result.view.announcement.slice(
    result.view.announcement.indexOf("2 selected results now name"),
  );
  assert.ok(renderedText.includes(providerAnnouncement));
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.loadInvoked, false);
});

test("distinguishes missing provider labels and keeps skipped sources separate", () => {
  const previous = results(
    [
      row("unknown-before", { provider: null }),
      row("unknown-after", { provider: "Provider A" }),
      row("outage", { sources: ["catalog-down"] }),
    ],
    ["unknown-before", "unknown-after", "outage"],
  );
  const current = results(
    [
      row("unknown-before", { provider: "Provider A" }),
      row("unknown-after", { provider: null }),
    ],
    [],
    {
      skipped: [
        { source: "catalog-down", reason: "offline", message: "Offline" },
      ],
    },
  );
  const result = compareSelectionProviderHandoff({ previous, current });

  assert.deepEqual(
    result.changed.map((item) => [item.previousProvider, item.currentProvider]),
    [
      [null, "Provider A"],
      ["Provider A", null],
    ],
  );
  assert.deepEqual(
    result.sourceSkipped.map((item) => item.id),
    ["outage"],
  );
  assert.equal(result.disappeared.length, 0);
});

test("reports temporary disappearance, then compares the return from offline results", () => {
  const prior = results([row("returning", { provider: null })], ["returning"]);
  const missing = compareSelectionProviderHandoff({
    previous: prior,
    current: results([]),
  });
  assert.deepEqual(
    missing.disappeared.map((item) => item.id),
    ["returning"],
  );

  const offline = {
    state: "offline",
    text: "helper",
    rows: [row("returning", { provider: "Cached provider" })],
    skipped: [],
  };
  const returned = pickerSelectionProviderHandoffView({
    previous: prior,
    current: offline,
  });
  assert.equal(returned.summary.isOffline, true);
  assert.deepEqual(
    returned.summary.changed.map((item) => item.id),
    ["returning"],
  );
  assert.match(returned.view.announcement, /saved offline results/);
  assert.match(
    textOf(returned.view.body),
    /Compared against saved offline results/,
  );
});
