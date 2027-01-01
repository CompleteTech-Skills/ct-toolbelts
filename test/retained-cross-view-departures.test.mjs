import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedBeforeAfterView } from "../packages/picker/src/retained-session-before-after.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import { composeRetainedBeltView } from "../packages/picker/src/retained-belt-preview.ts";

const sessionItem = (id, kind, overrides = {}) => ({
  id,
  kind,
  name: "helper",
  tokens: kind === "skill" ? 400 : 250,
  loaded: false,
  inContext: true,
  ...overrides,
});

test("retained departures stay identity-correct across changes, search, and belt preview", () => {
  const beforeSnapshot = [
    sessionItem("skill:reloaded", "skill"),
    sessionItem("tool:left", "tool", { definitionInContext: true }),
  ];
  const before = findRetained(beforeSnapshot);
  const currentSnapshot = [
    sessionItem("skill:reloaded", "skill", { loaded: true }),
    sessionItem("tool:left", "tool", { definitionInContext: false }),
    sessionItem("skill:current", "skill"),
  ];
  const after = findRetained(currentSnapshot);
  assert.deepEqual(
    after.map(({ id }) => id),
    ["skill:current"],
  );

  const changes = composeRetainedBeforeAfterView({
    before,
    after,
    currentSnapshot,
    newSession: { supported: true },
  });
  assert.deepEqual(
    changes.diff.departed.map(({ item, reason }) => [item.id, reason]),
    [
      ["skill:reloaded", "reloaded"],
      ["tool:left", "left-context"],
    ],
  );
  const changeHtml = renderNodes(changes.body);
  assert.match(changeHtml, /Reloaded: skill helper \(skill:reloaded\)/);
  assert.match(changeHtml, /Left context: tool helper \(tool:left\)/);
  assert.match(changeHtml, /Newly retained: skill helper \(skill:current\)/);
  assert.match(changeHtml, /value="new-session"/);
  assert.match(
    changes.announcement ?? "",
    /Reloaded: skill helper \(skill:reloaded\)/,
  );
  assert.match(
    changes.announcement ?? "",
    /Left context: tool helper \(tool:left\)/,
  );

  const noEvidence = composeRetainedBeforeAfterView({
    before,
    after,
    newSession: {
      supported: false,
      reason: "Session creation is unavailable.",
    },
  });
  assert.deepEqual(
    noEvidence.diff.departed.map(({ reason }) => reason),
    ["unknown", "unknown"],
  );
  const noEvidenceHtml = renderNodes(noEvidence.body);
  assert.match(noEvidenceHtml, /cause not in snapshot/);
  assert.match(noEvidenceHtml, /Disappearance does not prove a restart\./);
  assert.doesNotMatch(noEvidenceHtml, /Reloaded:|Left context:/);
  assert.match(noEvidenceHtml, /Session creation is unavailable\./);
  assert.doesNotMatch(noEvidenceHtml, /value="new-session"/);

  const searchState = {
    state: "results",
    text: "helper",
    rows: [
      {
        id: "result:current",
        kind: "skill",
        name: "helper",
        description: "Current skill",
        provider: "Example",
        sources: ["skills.sh"],
        trust: "Known",
        scores: [],
      },
      {
        id: "result:left",
        kind: "tool",
        name: "helper",
        description: "Old tool",
        provider: "Example",
        sources: ["local-tools"],
        trust: "Known",
        scores: [],
      },
    ],
    skipped: [],
  };
  const search = composeRetainedSearchView({
    searchState,
    retainedSnapshot: { staying: after },
    resultToUsageIds: {
      "result:current": "skill:current",
      "result:left": "tool:left",
    },
    newSession: { supported: true },
  });
  assert.deepEqual(
    search.matched.map(({ resultId, usageId }) => [resultId, usageId]),
    [["result:current", "skill:current"]],
  );
  const searchHtml = renderNodes(search.view.body);
  assert.match(searchHtml, /result-retained-/);
  assert.match(searchHtml, /Current skill/);
  assert.match(searchHtml, /Old tool/);
  assert.equal((searchHtml.match(/result-retained-/g) ?? []).length, 2);
  assert.match(
    search.view.announcement ?? "",
    /Still in the conversation: skill helper/,
  );

  const belt = composeRetainedBeltView({
    beltInput: {
      requestId: "belt-request",
      name: "Helper belt",
      warning: {
        score: 10,
        level: "good",
        label: "Good",
        symbol: "✓",
        message: null,
        note: null,
        confirm: "none",
      },
      items: [
        {
          id: "belt:current",
          kind: "skill",
          name: "helper",
          provider: "Example",
          trust: "Known",
          tokens: 400,
        },
        {
          id: "belt:left",
          kind: "tool",
          name: "helper",
          provider: "Example",
          trust: "Known",
          tokens: 250,
        },
      ],
    },
    retainedSnapshot: { staying: after },
    beltItemToUsageIds: {
      "belt:current": "skill:current",
      "belt:left": "tool:left",
    },
    newSession: { supported: true },
  });
  assert.deepEqual(
    belt.matched.map(({ beltItemId, usageId }) => [beltItemId, usageId]),
    [["belt:current", "skill:current"]],
  );
  const beltHtml = renderNodes(belt.view.body);
  assert.equal((beltHtml.match(/belt-retained-/g) ?? []).length, 1);
  assert.match(beltHtml, /value="new-session"/);
  assert.match(
    belt.view.announcement ?? "",
    /Still in the conversation: skill helper/,
  );

  const empty = composeRetainedBeforeAfterView({
    before: after,
    after: findRetained([]),
    currentSnapshot: [],
    newSession: { supported: true },
  });
  assert.deepEqual(
    empty.diff.departed.map(({ reason }) => reason),
    ["unknown"],
  );
  const emptyHtml = renderNodes(empty.body);
  assert.match(emptyHtml, /No longer retained \(cause not in snapshot\)/);
  assert.doesNotMatch(
    emptyHtml,
    /Still in the conversation|value="new-session"/,
  );
});
