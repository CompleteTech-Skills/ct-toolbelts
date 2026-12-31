import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
} from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  previewScoreSettingsJointSequence,
  scoreSettingsJointSequenceSection,
} from "../packages/picker/src/score-settings-joint-sequence.ts";

const tool = (tokens) => ({ kind: "tool", loaded: true, tokens });

function edit(label, changes) {
  const settings = { ...DEFAULT_SCORE_SETTINGS, ...changes };
  return {
    label,
    kind: "edit",
    values: Object.fromEntries(
      Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
    ),
  };
}

function drafts() {
  return {
    base: { ...DEFAULT_SCORE_SETTINGS },
    left: edit("Lower limit", { warning: 15 }),
    right: edit("Lower multiplier", { multiplier: 3 }),
  };
}

function sequence() {
  return {
    initial: { items: [], totalContext: 10_000 },
    groups: Array.from({ length: 6 }, () => [tool(600)]),
  };
}

function compare(input, loads = sequence()) {
  const before = structuredClone({ input, loads });
  const preview = previewScoreSettingsJointSequence(input, loads);
  const html = renderNodes([scoreSettingsJointSequenceSection(input, loads)]);
  assert.deepEqual({ input, loads }, before);
  assert.equal(preview.readOnly, true);
  assert.match(html, /<section aria-label=/);
  assert.match(html, /read-only/i);
  assert.doesNotMatch(html, /<(form|button|input|select|a)\b/i);
  return { ...preview, html };
}

function firstSteps(rows) {
  return rows.map(({ source, points }) => [
    source,
    ...points.map((point) => point.step),
  ]);
}

test("reducing the multiplier offsets an earlier warning from a lower limit", () => {
  const { rows, problems, html } = compare(drafts());
  assert.deepEqual(problems, []);
  // Groups add 15.5 to the base score and 9.5 with the smaller multiplier.
  assert.deepEqual(firstSteps(rows), [
    ["base", 2, 4, 5],
    ["left", 1, 4, 5],
    ["right", 3, 6, null],
    ["combined", 2, 6, null],
  ]);
  assert.equal(rows[3].points[0].score.display, "19");
  assert.equal(rows[3].points[2].status, "never-reached");
  assert.match(
    html,
    /scope="col">Warning<.*scope="col">Slow down<.*scope="col">Strong warning</s,
  );
  assert.match(
    html,
    /Saved settings.*Group 2.*Lower limit.*Group 1.*Lower multiplier.*Group 3.*Combined.*Group 2.*19.*Group 6.*Never reached/s,
  );
});

test("disjoint valid edits can cross limits together without losing either preview", () => {
  const input = {
    ...drafts(),
    left: edit("Raise warning", { warning: 45 }),
    right: edit("Slow sooner", { slowDown: 40 }),
  };
  const { rows, html } = compare(input);
  assert.deepEqual(firstSteps(rows), [
    ["base", 2, 4, 5],
    ["left", 3, 4, 5],
    ["right", 2, 3, 5],
  ]);
  assert.match(
    html,
    /Combined preview unavailable.*Warning limit must be lower than slow down limit/i,
  );
  assert.doesNotMatch(html, /<th scope="row">Combined/);
});

test("reset versus edit reports the disputed field and leaves saved preferences intact", async () => {
  const saved = { ...DEFAULT_SCORE_SETTINGS, warning: 35 };
  let content = JSON.stringify(saved);
  let writes = 0;
  const preferences = openScoreSettings({
    async read() {
      return content;
    },
    async replace(text) {
      writes++;
      content = text;
    },
  });
  const input = {
    base: (await preferences.read()).settings,
    left: { kind: "reset", label: "Original limits" },
    right: edit("Custom <limit>", { warning: 15 }),
  };
  const { rows, html } = compare(input);
  assert.deepEqual(firstSteps(rows), [
    ["base", 3, 4, 5],
    ["left", 2, 4, 5],
    ["right", 1, 4, 5],
  ]);
  assert.match(html, /Original limits.*restore defaults/i);
  assert.match(html, /Custom &lt;limit&gt;/);
  assert.match(html, /Combined preview unavailable.*disagree.*Warning limit/i);
  assert.doesNotMatch(html, /<th scope="row">Combined/);

  // The reset and an edit to a different field can be previewed together.
  input.right = edit("Scale", { ...saved, multiplier: 3 });
  const combined = compare(input).rows[3];
  assert.equal(combined.source, "combined");
  assert.deepEqual(combined.settings, {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 3,
  });
  assert.equal(writes, 0);
  assert.equal(content, JSON.stringify(saved));
  assert.deepEqual((await preferences.read()).settings, saved);
});

test("a second edit cannot silently repair an independently invalid draft", () => {
  const bad = edit("High warning", { warning: 55 });
  const valid = edit("Later slowdown", { slowDown: 60 });
  const { rows, html } = compare({ ...drafts(), left: bad, right: valid });
  assert.deepEqual(firstSteps(rows), [
    ["base", 2, 4, 5],
    ["right", 2, 4, 5],
  ]);
  assert.match(html, /High warning.*Warning limit must be lower/i);
  assert.match(html, /Combined preview unavailable.*both drafts/i);
  const neither = compare({
    ...drafts(),
    left: bad,
    right: edit("Missing", { multiplier: "" }),
  });
  assert.deepEqual(firstSteps(neither.rows), [["base", 2, 4, 5]]);
  assert.match(
    neither.html,
    /Missing.*Multiplier must be a plain decimal number/i,
  );
});

test("unknown capacity leaves every first point unknown", () => {
  const { rows, html } = compare(drafts(), {
    initial: { items: [] },
    groups: [[tool(600)]],
  });
  assert.equal(rows.length, 4);
  for (const { points } of rows) {
    assert.equal(points.length, 3);
    for (const point of points) {
      assert.equal(point.status, "unknown");
      assert.equal(point.step, null);
      assert.equal(point.score, null);
    }
  }
  assert.match(html, /Unknown/i);
  assert.doesNotMatch(html, /Never reached|Group 1|Already reached/i);
});

test("an initially elevated score is distinct from reaching a level in group one", () => {
  const { rows, html } = compare(drafts(), {
    initial: { items: [tool(2200)], totalContext: 10_000 },
    groups: [[tool(1000)]],
  });
  assert.deepEqual(firstSteps(rows), [
    ["base", 0, 0, 1],
    ["left", 0, 0, 1],
    ["right", 0, null, null],
    ["combined", 0, null, null],
  ]);
  assert.equal(rows[0].points[1].status, "already-reached");
  assert.equal(rows[0].points[2].status, "reached");
  assert.match(html, /Already reached.*55\.5.*Group 1.*81/s);
  assert.doesNotMatch(html, /Group 0/);
});

test("equivalent edits share the initial rounded warning even with no proposed groups", () => {
  const input = drafts();
  input.left = edit("Same label", { warning: "25.0", slowDown: "45.0" });
  input.right = edit("Same label", { slowDown: 45 });
  input.currentWarning = {
    score: "25",
    level: "warning",
    label: "Warning",
    symbol: "!",
    message: "Results may suffer.",
    note: null,
    confirm: "none",
  };
  const { rows, html } = compare(input, {
    initial: { items: [tool(9780)], totalContext: 100_000 },
    groups: [],
  });
  assert.deepEqual(
    rows.map((row) => row.source),
    ["base", "left", "right", "combined"],
  );
  assert.notEqual(rows[1].label, rows[2].label);
  assert.equal(rows[3].settings.slowDown, 45);
  for (const { points } of rows) {
    assert.equal(points[0].step, 0);
    assert.equal(points[0].score.display, "25");
    assert.equal(points[1].status, "never-reached");
  }
  assert.doesNotMatch(html, /Combined preview unavailable/i);
});
