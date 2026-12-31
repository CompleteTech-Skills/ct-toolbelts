import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  composeRetainedSearchView,
  matchRetainedSearchRows,
} from "../packages/picker/src/retained-search-badges.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { readPicks } from "../packages/picker/src/search-view.ts";

function makeRow(overrides = {}) {
  return {
    id: "result-1",
    kind: "skill",
    name: "Lint helper",
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function makeRetained(overrides = {}) {
  return {
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 1200,
    ...overrides,
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("marks exact matched results only with one supported new-session offer", () => {
  const matchedSkill = makeRow({
    id: "res-skill-retained",
    kind: "skill",
    name: "Lint helper",
  });
  const sameNameUnrelated = makeRow({
    id: "res-skill-unrelated",
    kind: "skill",
    name: "Lint helper",
    provider: "other-org",
  });
  const matchedTool = makeRow({
    id: "res-tool-retained",
    kind: "tool",
    name: "Lint helper",
  });
  const beltRow = makeRow({
    id: "res-belt",
    kind: "belt",
    name: "Lint helper",
  });

  const retainedSkill = makeRetained({
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 900,
  });
  const retainedTool = makeRetained({
    id: '["tool","lint-server","Lint helper"]',
    kind: "tool",
    name: "Lint helper",
    tokens: 450,
  });

  const result = composeRetainedSearchView({
    searchState: {
      state: "results",
      text: "lint",
      rows: [matchedSkill, sameNameUnrelated, matchedTool, beltRow],
      skipped: [],
    },
    retainedSnapshot: { staying: [retainedSkill, retainedTool] },
    resultToUsageIds: new Map([
      [matchedSkill.id, retainedSkill.id],
      [matchedTool.id, retainedTool.id],
      [beltRow.id, retainedSkill.id],
    ]),
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.matched.map((m) => m.resultId),
    [matchedSkill.id, matchedTool.id],
  );
  assert.equal(result.retainedItems.length, 2);

  const html = renderNodes(result.view.body);
  // Exact matches carry inline markers.
  assert.match(html, /id="result-retained-0"/);
  assert.match(html, /id="result-retained-2"/);
  // Same-name unrelated result and belt row are NOT marked and remain visible.
  assert.doesNotMatch(html, /id="result-retained-1"/);
  assert.doesNotMatch(html, /id="result-retained-3"/);
  assert.match(html, /id="result-1"/);
  assert.match(html, /id="result-3"/);
  assert.match(html, /other-org/);
  // Single new-session offer only, never starts a session automatically.
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
  assert.equal(countOccurrences(html, "Start a new session"), 1);
  assert.match(
    result.view.announcement ?? "",
    /Still in the conversation: skill Lint helper, tool Lint helper\./,
  );
});

test("does not cross-match a tool and skill sharing a label or mismatched kind", () => {
  const skillRow = makeRow({
    id: "skill-row",
    kind: "skill",
    name: "Formatter",
  });
  const toolRow = makeRow({
    id: "tool-row",
    kind: "tool",
    name: "Formatter",
  });
  const retainedTool = makeRetained({
    id: '["tool","fmt","Formatter"]',
    kind: "tool",
    name: "Formatter",
    tokens: 300,
  });

  // Intentionally mis-map the skill row to the tool's usage id.
  const matches = matchRetainedSearchRows(
    [skillRow, toolRow],
    { staying: [retainedTool] },
    {
      [skillRow.id]: retainedTool.id,
      [toolRow.id]: retainedTool.id,
    },
  );

  assert.deepEqual(
    matches.map((m) => m.resultId),
    [toolRow.id],
  );
});

test("offline result set shows markers and unsupported new-session guidance", () => {
  const offlineRow = makeRow({
    id: "offline-skill",
    kind: "skill",
    name: "Saved skill",
  });
  const otherOfflineRow = makeRow({
    id: "offline-other",
    kind: "tool",
    name: "Saved tool",
  });
  const retained = makeRetained({
    id: '["skill","Saved skill"]',
    kind: "skill",
    name: "Saved skill",
    tokens: 600,
  });

  const result = composeRetainedSearchView({
    searchState: {
      state: "offline",
      text: "saved",
      rows: [offlineRow, otherOfflineRow],
      skipped: [{ source: "skills.sh", reason: "offline", message: "Offline" }],
      selectedIds: [offlineRow.id],
    },
    retainedSnapshot: { staying: [retained] },
    resultToUsageIds: { [offlineRow.id]: retained.id },
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session from the picker.",
    },
  });

  const html = renderNodes(result.view.body);
  assert.match(html, /<h2>Offline<\/h2>/);
  assert.match(html, /id="result-retained-0"/);
  assert.doesNotMatch(html, /id="result-retained-1"/);
  assert.match(html, /id="result-1"/);
  assert.match(html, /This agent cannot start a new session from the picker\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.equal(countOccurrences(html, 'value="new-session"'), 0);
  assert.match(result.view.announcement ?? "", /^Offline\./);
  assert.match(
    result.view.announcement ?? "",
    /Still in the conversation: skill Saved skill\./,
  );
});

test("subsequent snapshot where retained text clears removes markers and offer without hiding results", () => {
  const first = makeRow({ id: "item-a", kind: "skill", name: "Item A" });
  const second = makeRow({ id: "item-b", kind: "tool", name: "Item B" });
  const retainedA = makeRetained({
    id: '["skill","Item A"]',
    kind: "skill",
    name: "Item A",
    tokens: 500,
  });
  const searchState = {
    state: "results",
    text: "item",
    rows: [first, second],
    skipped: [],
  };
  const mapping = new Map([[first.id, retainedA.id]]);

  const before = composeRetainedSearchView({
    searchState,
    retainedSnapshot: { staying: [retainedA] },
    resultToUsageIds: mapping,
    newSession: { supported: true },
  });
  assert.match(renderNodes(before.view.body), /id="result-retained-0"/);
  assert.match(renderNodes(before.view.body), /value="new-session"/);

  const afterCleared = composeRetainedSearchView({
    searchState,
    retainedSnapshot: { staying: [] },
    resultToUsageIds: mapping,
    newSession: { supported: true },
  });
  const clearedHtml = renderNodes(afterCleared.view.body);
  assert.deepEqual(afterCleared.matched, []);
  assert.deepEqual(afterCleared.retainedItems, []);
  assert.doesNotMatch(clearedHtml, /result-retained-/);
  assert.doesNotMatch(clearedHtml, /Unloaded, still in context/);
  assert.doesNotMatch(clearedHtml, /value="new-session"/);
  assert.match(clearedHtml, /id="result-0"/);
  assert.match(clearedHtml, /id="result-1"/);
  assert.equal(afterCleared.view.announcement, "2 results, 0 skipped sources.");
});

test("losing a match removes its marker while keeping remaining matches and other results", () => {
  const first = makeRow({ id: "item-a", kind: "skill", name: "Item A" });
  const second = makeRow({ id: "item-b", kind: "tool", name: "Item B" });
  const third = makeRow({ id: "item-c", kind: "skill", name: "Item C" });
  const retainedA = makeRetained({
    id: '["skill","Item A"]',
    kind: "skill",
    name: "Item A",
    tokens: 700,
  });
  const retainedB = makeRetained({
    id: '["tool","srv","Item B"]',
    kind: "tool",
    name: "Item B",
    tokens: 200,
  });

  const lostMapping = composeRetainedSearchView({
    searchState: {
      state: "results",
      text: "item",
      rows: [first, second, third],
      skipped: [],
    },
    retainedSnapshot: { staying: [retainedA, retainedB] },
    resultToUsageIds: { [second.id]: retainedB.id },
    newSession: { supported: true },
  });

  assert.deepEqual(
    lostMapping.matched.map((m) => m.resultId),
    [second.id],
  );
  const html = renderNodes(lostMapping.view.body);
  assert.doesNotMatch(html, /id="result-retained-0"/);
  assert.match(html, /id="result-retained-1"/);
  assert.doesNotMatch(html, /id="result-retained-2"/);
  assert.match(html, /id="result-0"/);
  assert.match(html, /id="result-1"/);
  assert.match(html, /id="result-2"/);
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
});

test("keeps selection and score preview return behavior intact", () => {
  const skill = makeRow({
    id: "skill-1",
    kind: "skill",
    name: "Lint helper",
    scores: [{ source: "skills.sh", label: "Stars", value: 42 }],
  });
  const tool = makeRow({
    id: "tool-1",
    kind: "tool",
    name: "JSON formatter",
  });
  const retained = makeRetained({
    id: '["skill","Lint helper"]',
    kind: "skill",
    name: "Lint helper",
    tokens: 800,
  });

  const snapshot = {
    text: "lint",
    rows: [skill, tool],
    skipped: [],
    state: {
      state: "results",
      text: "lint",
      rows: [skill, tool],
      skipped: [],
    },
  };

  let saved = startSearchPreviewReturn(snapshot);
  saved = updateSearchPreviewReturn(saved, snapshot, {
    action: ["pick-items"],
    item: [skill.id, tool.id],
  });
  const returnedState = returnToSearchResults(snapshot, saved);

  const composed = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: [retained] },
    resultToUsageIds: { [skill.id]: retained.id },
    newSession: { supported: true },
  });

  const html = renderNodes(composed.view.body);
  assert.match(html, new RegExp(`value="${skill.id}"[^>]* checked`));
  assert.match(html, new RegExp(`value="${tool.id}"[^>]* checked`));
  assert.match(html, /id="pick-items-form"/);
  assert.match(html, /skills\.sh: Stars 42/);
  assert.match(html, /id="result-retained-0"/);
  assert.deepEqual(
    readPicks({ item: [skill.id, tool.id] }, returnedState.rows),
    { ok: true, ids: [skill.id, tool.id] },
  );
});

test("rejects duplicate or invalid retained entries and ignores prototype keys", () => {
  const row = makeRow({ id: "toString", kind: "skill", name: "Safe" });
  const retained = makeRetained({
    id: '["skill","Safe"]',
    kind: "skill",
    name: "Safe",
    tokens: 100,
  });

  assert.deepEqual(
    matchRetainedSearchRows([row], { staying: [retained] }, {}),
    [],
  );

  assert.throws(
    () =>
      composeRetainedSearchView({
        searchState: {
          state: "results",
          text: "safe",
          rows: [row],
          skipped: [],
        },
        retainedSnapshot: { staying: [retained, retained] },
        resultToUsageIds: {},
        newSession: { supported: true },
      }),
    RangeError,
  );

  assert.throws(
    () =>
      composeRetainedSearchView({
        searchState: {
          state: "results",
          text: "safe",
          rows: [row],
          skipped: [],
        },
        retainedSnapshot: { staying: [{ ...retained, tokens: -1 }] },
        resultToUsageIds: {},
        newSession: { supported: true },
      }),
    RangeError,
  );
});
