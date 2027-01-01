import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  otherItemsSection,
  summarizeOtherItems,
} from "../packages/picker/src/other-items.ts";
import { announceOtherItemsChange } from "../packages/picker/src/other-usage-announcements.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";

function assertSection(section, summary, rows) {
  const html = renderNodes([section]);
  assert.match(html, /^<section><h2>Not loaded by Tool Belts<\/h2>/);
  assert.doesNotMatch(html, /<(?:form|button|input|select|a)\b/i);
  assert.deepEqual(
    Array.from(html.matchAll(/<p>(.*?)<\/p>/g), (m) => m[1]),
    [
      summary,
      "These use context too. They do not change the load score, and Tool Belts cannot unload them.",
    ],
  );
  assert.deepEqual(
    Array.from(html.matchAll(/<li>(.*?)<\/li>/g), (m) => m[1]),
    rows,
  );
}

function unloadIds(view) {
  const forms = renderNodes(view.body).matchAll(/<form\b[^>]*>(.*?)<\/form>/gs);
  return Array.from(forms, ([, form]) => {
    assert.match(form, /name="action" value="unload"/);
    assert.match(form, /<button\b[^>]*type="submit"[^>]*>Unload /);
    assert.doesNotMatch(form, /\bdisabled\b/);
    return form.match(/name="item" value="([^"]+)"/)?.[1];
  });
}

test("two measured zeros become unknown while the outside item count and known total stay fixed", () => {
  const loaded = [
    { id: "tool-1", kind: "tool", name: "shared", tokens: 1800 },
    { id: "skill-2", kind: "skill", name: "review", tokens: 1200 },
  ];
  const score = calculateLoadScore({
    items: loaded.map(({ kind, tokens }) => ({ kind, tokens, loaded: true })),
    totalContext: 10_000,
  });
  const snapshot = {
    loaded,
    staying: [],
    warning: describeScore(score, { estimate: false, personPresent: true }),
  };
  const baseline = loadedItemsView(snapshot);
  assert.match(
    renderNodes([baseline.body[0]]),
    /Strong warning<\/strong> 76<\/p>/,
  );
  assert.deepEqual(unloadIds(baseline), ["tool-1", "skill-2"]);

  const initial = {
    supported: true,
    items: [
      { kind: "tool", name: "shared", tokens: 1800 },
      { kind: "skill", name: "shared", tokens: 0 },
      { kind: "tool", name: "outline", tokens: 30 },
      { kind: "tool", name: "preview", tokens: 0 },
      { kind: "skill", name: "outline", tokens: 70 },
    ],
  };
  const revised = {
    supported: true,
    items: [
      { kind: "skill", name: "outline", tokens: 20 },
      { kind: "tool", name: "preview", tokens: null },
      { kind: "tool", name: "outline", tokens: 80 },
      { kind: "skill", name: "shared", tokens: null },
      { kind: "tool", name: "shared", tokens: 1800 },
    ],
  };

  function renderReport(report) {
    const view = loadedItemsWithOtherView(snapshot, report);
    assert.deepEqual(view.body.slice(0, -1), baseline.body);
    assert.equal(snapshot.warning.score, "76");
    assert.equal(snapshot.warning.confirm, "click");
    assert.equal(mayLoad(snapshot.warning, false), false);
    assert.equal(mayLoad(snapshot.warning, true), true);
    assert.deepEqual(unloadIds(view), ["tool-1", "skill-2"]);
    return view.body.at(-1);
  }

  function checkSupported(report, unknownSizes, rows) {
    const suffix =
      unknownSizes === 0 ? "" : `, plus ${unknownSizes} items of unknown size`;
    assert.deepEqual(summarizeOtherItems(report.items), {
      count: 5,
      knownTokens: 1900,
      unknownSizes,
    });
    assertSection(
      otherItemsSection(report),
      `5 items: about 1900 tokens (estimate)${suffix}`,
      ["tool shared: about 1800 tokens (estimate)", ...rows],
    );

    // Only the tool named shared belongs to Tool Belts. The skill stays visible.
    const filtered = filterOtherItems(report, snapshot);
    assert.deepEqual(summarizeOtherItems(filtered.items), {
      count: 4,
      knownTokens: 100,
      unknownSizes,
    });
    assertSection(
      renderReport(report),
      `4 items: about 100 tokens (estimate)${suffix}`,
      rows,
    );
  }

  checkSupported(initial, 0, [
    "skill outline: about 70 tokens (estimate)",
    "tool outline: about 30 tokens (estimate)",
    "tool preview: about 0 tokens (estimate)",
    "skill shared: about 0 tokens (estimate)",
  ]);
  const revisedRows = [
    "tool outline: about 80 tokens (estimate)",
    "skill outline: about 20 tokens (estimate)",
    "tool preview: Size not known",
    "skill shared: Size not known",
  ];
  checkSupported(revised, 2, revisedRows);
  assert.equal(
    announceOtherItemsChange(initial, revised, snapshot, snapshot),
    "Other items changed: 0 to 2 items of unknown size.",
  );

  const unsupported = { supported: false, reason: "Inventory unavailable" };
  assertSection(
    renderReport(unsupported),
    "This agent does not report them: Inventory unavailable",
    [],
  );
  checkSupported(revised, 2, revisedRows);
});
