import test from "node:test";
import assert from "node:assert/strict";
import { otherItemsReportNavigationView } from "../packages/picker/src/other-items-report-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "31",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};
const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const snapshot = (loaded = [], staying = [], currentWarning = warning) => ({
  loaded,
  staying,
  warning: currentWarning,
});
const report = {
  supported: true,
  items: [
    { kind: "skill", name: "managed", tokens: 900 },
    { kind: "tool", name: "managed", tokens: 700 },
    { kind: "skill", name: "free-skill", tokens: 200 },
    { kind: "tool", name: "free-tool", tokens: 100 },
    { kind: "tool", name: "unknown", tokens: null },
  ],
};

function html(view) {
  return renderNodes(view.body);
}

test("keeps the summary visible and lets keyboard controls browse kind and size", () => {
  const view = otherItemsReportNavigationView(
    report,
    snapshot([row("managed-skill", "skill", "managed")]),
    { expanded: true },
  );
  const rendered = html(view);

  assert.match(rendered, /Not loaded by Tool Belts/);
  assert.match(
    rendered,
    /Partial report, 4 items: about 1000 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(rendered, /Hide inventory details/);
  assert.match(rendered, /name="kind"/);
  assert.match(rendered, /name="size"/);
  assert.match(rendered, /<button type="submit">Browse<\/button>/);
  assert.match(rendered, /tool managed: about 700 tokens/);
  assert.doesNotMatch(rendered, /skill managed:/);
  assert.match(rendered, /Size not known/);
  assert.doesNotMatch(rendered, /<button[^>]*>Unload/);
});

test("applies browse filters after filtering the full loaded and retained snapshot", () => {
  const view = otherItemsReportNavigationView(
    report,
    snapshot(
      [row("managed-skill", "skill", "managed")],
      [row("retained-tool", "tool", "managed")],
    ),
    { kind: "tool", size: "known", expanded: true },
  );
  const rendered = html(view);

  assert.match(rendered, /Showing 1 item/);
  assert.match(rendered, /tool free-tool: about 100 tokens/);
  assert.doesNotMatch(rendered, /managed:/);
  assert.doesNotMatch(rendered, /unknown:/);
});

test("keeps unsupported and empty reports distinct", () => {
  const unsupported = html(
    otherItemsReportNavigationView(
      { supported: false, reason: "agent has no inventory API" },
      snapshot(),
    ),
  );
  const empty = html(
    otherItemsReportNavigationView({ supported: true, items: [] }, snapshot()),
  );

  assert.match(unsupported, /agent has no inventory API/);
  assert.doesNotMatch(unsupported, /None reported/);
  assert.match(empty, /None reported/);
  assert.doesNotMatch(empty, /agent has no inventory API/);
});

test("shows duplicate names across kinds independently and preserves score and warning", () => {
  const current = snapshot(
    [row("loaded-skill", "skill", "duplicate", 50)],
    [row("staying-tool", "tool", "duplicate", 25)],
  );
  const before = structuredClone(current.warning);
  const view = otherItemsReportNavigationView(
    {
      supported: true,
      items: [
        { kind: "skill", name: "duplicate", tokens: 900 },
        { kind: "tool", name: "duplicate", tokens: 800 },
        { kind: "tool", name: "external", tokens: 60 },
      ],
    },
    current,
    { kind: "any", size: "any", expanded: true },
  );
  const rendered = html(view);

  assert.match(rendered, /1 item: about 60 tokens/);
  assert.match(rendered, /tool external:/);
  assert.doesNotMatch(rendered, /duplicate:/);
  assert.deepEqual(current.warning, before);
  assert.equal(view.body.length, 1);
  assert.deepEqual(current.warning, before);
});

test("refreshing after the final matching item disappears returns an empty inventory", () => {
  const disappearing = {
    supported: true,
    items: [{ kind: "skill", name: "free-skill", tokens: 200 }],
  };
  const initial = otherItemsReportNavigationView(disappearing, snapshot(), {
    kind: "skill",
    size: "any",
    expanded: true,
  });
  assert.match(html(initial), /free-skill:/);

  const refreshed = otherItemsReportNavigationView(
    disappearing,
    snapshot([row("loaded", "skill", "free-skill")]),
    { kind: "skill", size: "any", expanded: true },
  );
  assert.match(html(refreshed), /None reported/);
  assert.doesNotMatch(html(refreshed), /free-skill:/);
});
