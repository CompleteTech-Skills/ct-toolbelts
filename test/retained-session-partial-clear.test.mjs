import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import {
  compareRetained,
  composeRetainedBeforeAfterView,
  retainedChangeAnnouncement,
  retainedChangeNote,
} from "../packages/picker/src/retained-session-before-after.ts";

const item = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const extractSection = (html, heading) => {
  const index = html.indexOf(heading);
  assert.notEqual(index, -1, `Expected heading "${heading}" in HTML`);
  return html.slice(index);
};

test("staged partial clear drops one skill, keeps one, reloads a same-named tool, then clears to empty", () => {
  const beforeSnapshot = [
    item("skill:gone", "skill", "helper", 300),
    item("skill:stays", "skill", "helper", 200),
    item("tool:reloaded", "tool", "helper", 150, {
      definitionInContext: true,
    }),
  ];
  const before = findRetained(beforeSnapshot);
  assert.deepEqual(
    before.map(({ id }) => id),
    ["skill:gone", "skill:stays", "tool:reloaded"],
  );

  const partialSnapshot = [
    item("skill:gone", "skill", "helper", 300, { inContext: false }),
    item("skill:stays", "skill", "helper", 200),
    item("tool:reloaded", "tool", "helper", 150, {
      loaded: true,
      definitionInContext: true,
    }),
  ];
  const afterPartial = findRetained(partialSnapshot);
  assert.deepEqual(
    afterPartial.map(({ id }) => id),
    ["skill:stays"],
  );

  const partialView = composeRetainedBeforeAfterView({
    before,
    after: afterPartial,
    currentSnapshot: partialSnapshot,
    newSession: { supported: true },
  });
  assert.equal(partialView.diff.unchanged, false);
  assert.deepEqual(partialView.diff.added, []);
  assert.deepEqual(
    partialView.diff.stayed.map(({ id }) => id),
    ["skill:stays"],
  );
  assert.deepEqual(
    partialView.diff.departed.map(({ item: entry, reason }) => [
      entry.id,
      reason,
    ]),
    [
      ["skill:gone", "left-context"],
      ["tool:reloaded", "reloaded"],
    ],
  );

  const partialHtml = renderNodes(partialView.body);
  assert.match(partialHtml, /Already retained: skill helper \(skill:stays\)\./);
  assert.match(partialHtml, /Left context: skill helper \(skill:gone\)\./);
  assert.match(partialHtml, /Reloaded: tool helper \(tool:reloaded\)\./);

  const currentListHtml = extractSection(
    partialHtml,
    "Still in the conversation",
  );
  assert.match(currentListHtml, /<strong>skill: helper<\/strong>/);
  assert.match(currentListHtml, /about 200 tokens \(estimate\)/);
  assert.doesNotMatch(currentListHtml, /300 tokens/);
  assert.doesNotMatch(currentListHtml, /150 tokens/);
  assert.doesNotMatch(currentListHtml, /tool: helper/);
  assert.match(currentListHtml, /name="action" value="new-session"/);
  assert.match(currentListHtml, /name="confirm" value="yes"/);
  assert.match(currentListHtml, /Start a new session/);

  assert.match(
    partialView.announcement ?? "",
    /Already retained: skill helper \(skill:stays\)\./,
  );
  assert.match(
    partialView.announcement ?? "",
    /Left context: skill helper \(skill:gone\)\./,
  );
  assert.match(
    partialView.announcement ?? "",
    /Reloaded: tool helper \(tool:reloaded\)\./,
  );
  assert.match(
    partialView.announcement ?? "",
    /Still in the conversation: skill helper\./,
  );

  // Manual composition matches composeRetainedBeforeAfterView.
  const manualDiff = compareRetained(before, afterPartial, partialSnapshot);
  assert.deepEqual(manualDiff, partialView.diff);
  assert.deepEqual(retainedChangeNote(manualDiff), partialView.changeNote);
  assert.deepEqual(
    retainedSection(afterPartial, { supported: true }),
    partialView.retained,
  );
  assert.equal(
    [retainedChangeAnnouncement(manualDiff), retainedAnnouncement(afterPartial)]
      .filter(Boolean)
      .join(" "),
    partialView.announcement,
  );

  // Follow with an empty remainder and confirm the offer goes away.
  const emptySnapshot = [
    item("skill:gone", "skill", "helper", 300, { inContext: false }),
    item("skill:stays", "skill", "helper", 200, { inContext: false }),
    item("tool:reloaded", "tool", "helper", 150, {
      loaded: true,
      definitionInContext: true,
    }),
  ];
  const afterEmpty = findRetained(emptySnapshot);
  assert.deepEqual(afterEmpty, []);
  assert.equal(retainedSection(afterEmpty, { supported: true }), null);

  const emptyView = composeRetainedBeforeAfterView({
    before: afterPartial,
    after: afterEmpty,
    currentSnapshot: emptySnapshot,
    newSession: { supported: true },
  });
  assert.equal(emptyView.retained, null);
  assert.deepEqual(
    emptyView.diff.departed.map(({ item: entry, reason }) => [
      entry.id,
      reason,
    ]),
    [["skill:stays", "left-context"]],
  );

  const emptyHtml = renderNodes(emptyView.body);
  assert.match(emptyHtml, /Left context: skill helper\./);
  assert.doesNotMatch(emptyHtml, /Still in the conversation/);
  assert.doesNotMatch(emptyHtml, /value="new-session"/);
  assert.doesNotMatch(emptyHtml, /Start a new session/);
  assert.equal(emptyView.announcement, "Left context: skill helper.");
});

test("constant retained count through same-named replacements still reflects the current remainder and clears cleanly", () => {
  const beforeSnapshot = [
    item("skill:gone", "skill", "helper", 300),
    item("skill:stays", "skill", "helper", 200),
    item("tool:reloaded", "tool", "helper", 150, {
      definitionInContext: true,
    }),
  ];
  const beforeCopy = structuredClone(beforeSnapshot);
  const before = findRetained(beforeSnapshot);

  // Total retained count stays at 3, but two items are replaced by new
  // unloaded items sharing the same name across both skill and tool kinds.
  const replacedSnapshot = [
    item("skill:gone", "skill", "helper", 300, { inContext: false }),
    item("skill:stays", "skill", "helper", 200),
    item("tool:reloaded", "tool", "helper", 150, {
      loaded: true,
      definitionInContext: true,
    }),
    item("skill:new", "skill", "helper", 120),
    item("tool:new", "tool", "helper", 100, { definitionInContext: true }),
  ];
  const replacedCopy = structuredClone(replacedSnapshot);
  const afterReplaced = findRetained(replacedSnapshot);

  assert.equal(before.length, 3);
  assert.equal(afterReplaced.length, 3);
  assert.deepEqual(
    afterReplaced.map(({ id }) => id),
    ["skill:stays", "skill:new", "tool:new"],
  );

  const view = composeRetainedBeforeAfterView({
    before,
    after: afterReplaced,
    currentSnapshot: replacedSnapshot,
    newSession: { supported: true },
  });
  assert.equal(view.diff.unchanged, false);
  assert.deepEqual(
    view.diff.added.map(({ id }) => id),
    ["skill:new", "tool:new"],
  );
  assert.deepEqual(
    view.diff.stayed.map(({ id }) => id),
    ["skill:stays"],
  );
  assert.deepEqual(
    view.diff.departed.map(({ item: entry, reason }) => [entry.id, reason]),
    [
      ["skill:gone", "left-context"],
      ["tool:reloaded", "reloaded"],
    ],
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /Newly retained: skill helper \(skill:new\), tool helper \(tool:new\)\./,
  );
  assert.match(html, /Already retained: skill helper \(skill:stays\)\./);
  assert.match(html, /Left context: skill helper \(skill:gone\)\./);
  assert.match(html, /Reloaded: tool helper \(tool:reloaded\)\./);

  const currentListHtml = extractSection(html, "Still in the conversation");
  assert.match(currentListHtml, /<strong>skill: helper \(1 of 2\)<\/strong>/);
  assert.match(currentListHtml, /<strong>skill: helper \(2 of 2\)<\/strong>/);
  assert.match(currentListHtml, /<strong>tool: helper<\/strong>/);
  assert.match(currentListHtml, /about 200 tokens \(estimate\)/);
  assert.match(currentListHtml, /about 120 tokens \(estimate\)/);
  assert.match(currentListHtml, /about 100 tokens \(estimate\)/);
  assert.doesNotMatch(currentListHtml, /300 tokens/);
  assert.doesNotMatch(currentListHtml, /150 tokens/);
  assert.match(currentListHtml, /name="action" value="new-session"/);
  assert.match(currentListHtml, /Start a new session/);

  assert.match(
    view.announcement ?? "",
    /Newly retained: skill helper \(skill:new\), tool helper \(tool:new\)\./,
  );
  assert.match(
    view.announcement ?? "",
    /Still in the conversation: skill helper, skill helper, tool helper\./,
  );

  // Follow with an empty remainder where the new tool loses its definition
  // and both remaining skills leave context.
  const emptySnapshot = [
    item("skill:stays", "skill", "helper", 200, { inContext: false }),
    item("skill:new", "skill", "helper", 120, { inContext: false }),
    item("tool:new", "tool", "helper", 100, { definitionInContext: false }),
  ];
  const afterEmpty = findRetained(emptySnapshot);
  assert.deepEqual(afterEmpty, []);

  const emptyView = composeRetainedBeforeAfterView({
    before: afterReplaced,
    after: afterEmpty,
    currentSnapshot: emptySnapshot,
    newSession: { supported: true },
  });
  assert.equal(emptyView.retained, null);
  assert.deepEqual(
    emptyView.diff.departed.map(({ item: entry, reason }) => [
      entry.id,
      reason,
    ]),
    [
      ["skill:stays", "left-context"],
      ["skill:new", "left-context"],
      ["tool:new", "left-context"],
    ],
  );
  const emptyHtml = renderNodes(emptyView.body);
  assert.match(
    emptyHtml,
    /Left context: skill helper \(skill:stays\), skill helper \(skill:new\), tool helper \(tool:new\)\./,
  );
  assert.doesNotMatch(emptyHtml, /Still in the conversation/);
  assert.doesNotMatch(emptyHtml, /value="new-session"/);

  // Inputs remain untouched.
  assert.deepEqual(beforeSnapshot, beforeCopy);
  assert.deepEqual(replacedSnapshot, replacedCopy);
});

test("unsupported new sessions omit the form button and missing snapshots mark departures unknown", () => {
  const before = findRetained([
    item("skill:a", "skill", "helper", 250),
    item("tool:b", "tool", "helper", 100, { definitionInContext: true }),
  ]);
  const after = findRetained([item("skill:a", "skill", "helper", 250)]);

  const view = composeRetainedBeforeAfterView({
    before,
    after,
    newSession: {
      supported: false,
      reason: "Session creation is unavailable.",
    },
  });
  assert.deepEqual(
    view.diff.departed.map(({ item: entry, reason }) => [entry.id, reason]),
    [["tool:b", "unknown"]],
  );

  const html = renderNodes(view.body);
  assert.match(
    html,
    /No longer retained \(cause not in snapshot\): tool helper \(tool:b\)\. Disappearance does not prove a restart\./,
  );
  assert.doesNotMatch(html, /Reloaded:|Left context:/);
  assert.match(html, /Session creation is unavailable\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button/);
  assert.doesNotMatch(html, /name="action"/);

  const clearedView = composeRetainedBeforeAfterView({
    before: after,
    after: findRetained([]),
    newSession: {
      supported: false,
      reason: "Session creation is unavailable.",
    },
  });
  assert.equal(clearedView.retained, null);
  const clearedHtml = renderNodes(clearedView.body);
  assert.doesNotMatch(clearedHtml, /Session creation is unavailable\./);
  assert.doesNotMatch(clearedHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(clearedHtml, /Still in the conversation/);
});

test("empty-to-empty refresh renders nothing and invalid inputs are rejected", () => {
  const emptyView = composeRetainedBeforeAfterView({
    before: findRetained([]),
    after: findRetained([]),
    currentSnapshot: [],
    newSession: { supported: true },
  });
  assert.equal(emptyView.diff.unchanged, true);
  assert.equal(emptyView.changeNote, null);
  assert.equal(emptyView.retained, null);
  assert.deepEqual(emptyView.body, []);
  assert.equal(emptyView.announcement, null);

  assert.throws(
    () =>
      findRetained([
        item("dup", "skill", "helper", 10),
        item("dup", "tool", "helper", 20),
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      compareRetained([item("bad", "skill", "helper", -1)], findRetained([])),
    RangeError,
  );
});
