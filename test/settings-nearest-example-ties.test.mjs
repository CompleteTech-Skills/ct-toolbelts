import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsNearestExamples } from "../packages/picker/src/score-settings-nearest-example.ts";
import { scoreSettingsNearestExampleTies } from "../packages/picker/src/settings-nearest-example-ties.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function render(settings) {
  const view = scoreSettingsNearestExampleTies(settings);
  return {
    ...view,
    html: renderPage({
      title: "Settings",
      body: [view.section],
      announcement: view.announcement,
    }),
  };
}

function summaryFrom(result) {
  const item = (example) => `${example.score.display} — ${example.name}`;
  return result.boundaries
    .map((boundary) => {
      const sides = [
        `${boundary.belowLabel}: ${boundary.below.map(item).join("; ") || "none"}`,
        `${boundary.equalLabel}: ${boundary.equal.map(item).join("; ") || "none"}`,
        `${boundary.aboveLabel}: ${boundary.above.map(item).join("; ") || "none"}`,
      ];
      return `${boundary.label} ${boundary.limit}. ${sides.join(". ")}.`;
    })
    .join(" ");
}

test("renders worked examples around every default cutoff, including the 56.9 boundary", () => {
  const expected = scoreSettingsNearestExamples(DEFAULT_SCORE_SETTINGS);
  const view = render(DEFAULT_SCORE_SETTINGS);

  assert.equal(expected.valid, true);
  assert.match(view.html, /Worked examples nearest each score limit/);
  assert.match(
    view.html,
    /Documented worked examples \(not current session data\)/,
  );
  assert.match(view.html, /Slow down limit: 50/);
  assert.match(view.html, /Nearest example above/);
  assert.match(
    view.html,
    /56\.9 — 20 tools of 300 tokens \| 32K, at the start/,
  );
  assert.equal(view.announcement, summaryFrom(expected));
  assert.match(
    view.announcement,
    /Slow down limit 50\. Nearest example below: 32\.5/,
  );
  assert.match(view.announcement, /Nearest example above: 56\.9/);
});

test("keeps all examples tied on either side when the multiplier ties displays", () => {
  const settings = {
    warning: 10.1,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 0.01,
  };
  const expected = scoreSettingsNearestExamples(settings);
  const view = render(settings);

  assert.equal(expected.valid, true);
  assert.ok(expected.boundaries[0].below.length > 1);
  for (const example of expected.boundaries[0].below) {
    assert.match(
      view.html,
      new RegExp(example.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }
  assert.equal(view.announcement, summaryFrom(expected));
});

test("states explicitly when a cutoff has no examples on either side", () => {
  const settings = {
    warning: 100,
    slowDown: 110,
    strongWarning: 120,
    multiplier: 5,
  };
  const expected = scoreSettingsNearestExamples(settings);
  const view = render(settings);

  assert.equal(expected.valid, true);
  assert.deepEqual(
    expected.boundaries[0].below.map(({ score }) => score.display),
    ["85"],
  );
  assert.deepEqual(expected.boundaries[0].equal, []);
  assert.deepEqual(expected.boundaries[0].above, []);
  assert.match(view.html, /No example exactly at this boundary[\s\S]*?None/);
  assert.match(view.html, /No example above this boundary[\s\S]*?None/);
  assert.equal(view.announcement, summaryFrom(expected));
});

test("reports invalid ascending order in the section and summary announcement", () => {
  const settings = { ...DEFAULT_SCORE_SETTINGS, warning: 50, slowDown: 40 };
  const expected = scoreSettingsNearestExamples(settings);
  const view = render(settings);

  assert.equal(expected.valid, false);
  assert.deepEqual(view.announcement, expected.problems.join(" "));
  assert.match(
    view.html,
    /Proposed settings: Warning limit must be lower than slow down limit\./,
  );
  assert.doesNotMatch(view.html, /Nearest example above/);
});
