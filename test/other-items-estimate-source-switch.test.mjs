import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const active = { kind: "skill", name: "outline" };
const retained = { kind: "skill", name: "notes" };
const pending = { kind: "tool", serverId: "docs", name: "lookup" };

function usageCycle() {
  const start = startUsageContext({
    report: { totalWindow: 1_000, freeSpace: null },
    userSetting: null,
  });
  const events = [
    { ...active, event: "loaded", text: "a".repeat(317) },
    { ...retained, event: "loaded", text: "r".repeat(157) },
    { ...retained, event: "unloaded" },
    { ...pending, event: "loaded", codeMode: true },
  ];
  const reported = [
    { ...active, loaded: true, resident: false, tokens: 50 },
    { ...retained, loaded: false, inContext: true, resident: true, tokens: 30 },
    {
      ...pending,
      loaded: true,
      resident: false,
      definitionInContext: false,
      tokens: 450,
    },
  ];
  const initial = applyUsageContext(start, { reported, events });
  const estimated = applyUsageContext(initial, { events });
  const restored = applyUsageContext(estimated, { reported, events });
  return [initial, estimated, restored];
}

function inventory(skillSize, toolSize) {
  return {
    supported: true,
    items: [
      // The agent also lists managed items, with unrelated sizes.
      { ...active, tokens: 901 },
      { ...retained, tokens: 902 },
      { kind: "tool", name: "docs/lookup", tokens: 903 },
      { kind: "skill", name: "glossary", tokens: skillSize },
      { kind: "tool", name: "calendar", tokens: toolSize },
    ],
  };
}

function checkInventory(snapshot, report, summary, rows) {
  const base = loadedItemsView(snapshot);
  const before = structuredClone(snapshot);
  const view = loadedItemsWithOtherView(snapshot, report);
  assert.deepEqual(snapshot, before);
  assert.deepEqual({ ...view, body: view.body.slice(0, -1) }, base);

  const section = view.body.at(-1);
  assert.equal(section.tag, "section");
  const html = renderNodes([section]);
  assert.ok(html.includes("<h2>Not loaded by Tool Belts</h2>"));
  assert.ok(html.includes(`<p>${summary}</p>`), html);
  assert.deepEqual(
    html.match(/<li>.*?<\/li>/g),
    rows.map((row) => `<li>${row}</li>`),
  );
  assert.doesNotMatch(html, /<(?:form|input|button|a)\b|Unload /);
  return view;
}

test("the same outside items stay separate as usage falls back to history and recovers", () => {
  const report = inventory(12, null);
  const original = structuredClone(report);
  const sections = [];
  for (const [index, state] of usageCycle().entries()) {
    const estimated = index === 1;
    const { input, usageBasis } = getScoreInput(state);
    assert.equal(usageBasis, estimated ? "estimated" : "reported");

    // Only outline and the retained notes count. The unseen definition
    // stays in the loaded list even when its reported size is nonzero.
    const score = calculateLoadScore(input);
    assert.equal(score.itemCount, 2);
    assert.equal(score.tokensUsed, estimated ? 120 : 80);
    assert.equal(score.display, estimated ? "31" : "21");

    const snapshot = buildLoadedSnapshot(state);
    const { loaded, staying, warning } = snapshot;
    assert.deepEqual(
      loaded.map(({ name, tokens }) => [name, tokens]),
      estimated
        ? [
            ["outline", 80],
            ["docs/lookup", 0],
          ]
        : [
            ["docs/lookup", 450],
            ["outline", 50],
          ],
    );
    assert.deepEqual(staying, [
      { ...retained, id: usageItemId(retained), tokens: estimated ? 40 : 30 },
    ]);
    assert.equal(warning.score, score.display);
    assert.equal(warning.level, estimated ? "warning" : "good");
    assert.equal(
      warning.note,
      estimated ? "Estimate: item sizes are estimated." : null,
    );

    const view = checkInventory(
      snapshot,
      report,
      "2 items: about 12 tokens (estimate), plus 1 item of unknown size",
      [
        "skill glossary: about 12 tokens (estimate)",
        "tool calendar: Size not known",
      ],
    );
    assert.deepEqual(report, original);
    const [banner, loadedSection, retainedSection, otherSection] = view.body;
    sections.push(otherSection);
    const bannerHtml = renderNodes([banner]);
    if (estimated) {
      assert.match(bannerHtml, /Warning<\/strong> 31/);
      assert.match(bannerHtml, /Results may suffer with this much loaded\./);
      assert.match(bannerHtml, /Estimate: item sizes are estimated\./);
    } else {
      assert.match(bannerHtml, /Good<\/strong> 21/);
      assert.doesNotMatch(bannerHtml, /Estimate:|Results may suffer/);
    }
    const loadedHtml = renderNodes([loadedSection]);
    for (const { kind, name, tokens } of loaded) {
      assert.ok(
        loadedHtml.includes(`${kind}: ${name} — about ${tokens} tokens`),
      );
      assert.ok(loadedHtml.includes(`Unload ${name}</button>`));
    }
    assert.equal(loadedHtml.match(/<form\b/g)?.length, 2);
    const retainedHtml = renderNodes([retainedSection]);
    assert.match(retainedHtml, /Unloaded, but still counting/);
    assert.ok(
      retainedHtml.includes(`skill: notes — about ${staying[0].tokens} tokens`),
    );
    assert.doesNotMatch(retainedHtml, /<form\b|<button\b/);
  }
  assert.deepEqual(sections[1], sections[0]);
  assert.deepEqual(sections[2], sections[0]);
});

test("changing only outside sizes updates their summary without changing either source's score or controls", () => {
  for (const state of usageCycle()) {
    const snapshot = buildLoadedSnapshot(state);
    checkInventory(
      snapshot,
      inventory(12, 600),
      "2 items: about 612 tokens (estimate)",
      [
        "tool calendar: about 600 tokens (estimate)",
        "skill glossary: about 12 tokens (estimate)",
      ],
    );
    checkInventory(
      snapshot,
      inventory(null, 0),
      "2 items: about 0 tokens (estimate), plus 1 item of unknown size",
      [
        "tool calendar: about 0 tokens (estimate)",
        "skill glossary: Size not known",
      ],
    );
    checkInventory(snapshot, inventory(null, null), "2 items: Size not known", [
      "tool calendar: Size not known",
      "skill glossary: Size not known",
    ]);
  }
});
